/**
 * Real wallet reader: reads the owner's token accounts from a Solana RPC
 * (in the app, the /api/rpc proxy) under both the Token program and Token-2022, using
 * `jsonParsed` encoding. Plain JSON-RPC over fetch, so it runs in the browser
 * and on the server alike.
 */
import { PublicKey } from "@solana/web3.js";
import { RateLimitedError, RefusedError, type Address, type TokenAccount, type TokenExtensions, type WalletReader } from "@/engine";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const METAPLEX_METADATA_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
/** getMultipleAccounts accepts at most 100 addresses per call. */
const MAX_ACCOUNTS_PER_CALL = 100;

/**
 * Token-2022 extensions that never stop Dustwipe from burning and closing.
 * Any extension not listed here (or handled explicitly below) is treated as blocking.
 */
const HARMLESS_ACCOUNT_EXTENSIONS = new Set([
  "uninitialized",
  "immutableOwner",
  "transferFeeAmount", // withheld fees are moved to the mint first
  "memoTransfer", // only affects incoming transfers
  "cpiGuard", // only restricts burning/closing through CPI; Dustwipe acts at the top level
  "nonTransferableAccount", // can still be burned and closed
  "transferHookAccount", // hooks don't run on burn
  "pausableAccount", // the mint's pausableConfig says whether it is paused
]);
/** Mint extensions that make burning fail (an empty account can still be closed). */
const BURN_BLOCKING_MINT_EXTENSIONS = new Set(["confidentialMintBurn"]);
const HARMLESS_MINT_EXTENSIONS = new Set([
  "transferFeeConfig",
  "mintCloseAuthority",
  "confidentialTransferMint",
  "confidentialTransferFeeConfig",
  "defaultAccountState",
  "nonTransferable",
  "interestBearingConfig",
  "permanentDelegate",
  "transferHook",
  "metadataPointer",
  "tokenMetadata",
  "groupPointer",
  "tokenGroup",
  "groupMemberPointer",
  "tokenGroupMember",
  "scaledUiAmountConfig",
  "pausableConfig", // blocks burning only when paused, checked below
  "permissionedBurnConfig", // blocks burning only when an authority is set, checked below
]);
/** Mint extensions that mark a Token-2022 NFT collection or collection member. */
const NFT_GROUP_EXTENSIONS = new Set(["tokenGroup", "tokenGroupMember", "groupPointer", "groupMemberPointer"]);

export interface ParsedExtension {
  extension: string;
  state?: Record<string, unknown>;
}

interface ParsedTokenAccountInfo {
  mint: Address;
  owner: Address;
  closeAuthority?: Address;
  state: "initialized" | "frozen" | "uninitialized";
  isNative?: boolean;
  rentExemptReserve?: { amount: string };
  tokenAmount: { amount: string; decimals: number };
  extensions?: ParsedExtension[];
}

interface ParsedMintInfo {
  decimals: number;
  supply: string;
  extensions?: ParsedExtension[];
}

interface RpcAccount<T> {
  lamports: number;
  owner: Address;
  data: { parsed?: { info: T; type: string } } | [string, string];
}

export function createRpcWalletReader(rpcUrl: string): WalletReader {
  let requestId = 0;
  async function rpc<T>(method: string, params: unknown[]): Promise<T> {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
    });
    if (!response.ok) {
      const message = `RPC ${method} failed: HTTP ${response.status}`;
      if (response.status === 429) throw new RateLimitedError(message);
      if (response.status >= 400 && response.status < 500) throw new RefusedError(message);
      throw new Error(message);
    }
    const body = (await response.json()) as { result?: T; error?: { message: string } };
    if (body.error) throw new Error(`RPC ${method} failed: ${body.error.message}`);
    return body.result as T;
  }

  async function tokenAccountsOf(owner: Address, programId: Address) {
    const result = await rpc<{ value: { pubkey: Address; account: RpcAccount<ParsedTokenAccountInfo> }[] }>(
      "getTokenAccountsByOwner",
      [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }],
    );
    return result.value;
  }

  async function multipleAccounts<T>(addresses: Address[], options: Record<string, unknown>) {
    const accounts: (RpcAccount<T> | null)[] = [];
    for (let i = 0; i < addresses.length; i += MAX_ACCOUNTS_PER_CALL) {
      const result = await rpc<{ value: (RpcAccount<T> | null)[] }>("getMultipleAccounts", [
        addresses.slice(i, i + MAX_ACCOUNTS_PER_CALL),
        { commitment: "confirmed", ...options },
      ]);
      accounts.push(...result.value);
    }
    return accounts;
  }

  return {
    async getTokenAccounts(owner) {
      const [classic, token2022] = await Promise.all([
        tokenAccountsOf(owner, TOKEN_PROGRAM),
        tokenAccountsOf(owner, TOKEN_2022_PROGRAM),
      ]);
      const raw = [
        ...classic.map((entry) => ({ ...entry, program: "token" as const })),
        ...token2022.map((entry) => ({ ...entry, program: "token-2022" as const })),
      ];

      const mints = [...new Set(raw.map((entry) => parsedInfo(entry.account)?.mint).filter(isDefined))];
      const mintAccounts = await multipleAccounts<ParsedMintInfo>(mints, { encoding: "jsonParsed" });
      const mintInfo = new Map(mints.map((mint, i) => [mint, parsedInfo(mintAccounts[i])]));

      // Metaplex edition accounts exist only for NFTs: check them for indivisible tokens
      // whose supply isn't already a giveaway.
      const editionCandidates = mints.filter((mint) => {
        const info = mintInfo.get(mint);
        return info?.decimals === 0 && info.supply !== "1";
      });
      const editions = await multipleAccounts<unknown>(editionCandidates.map(editionAddress), {
        encoding: "base64",
        dataSlice: { offset: 0, length: 0 },
      });
      const hasEdition = new Set(editionCandidates.filter((_, i) => editions[i] !== null));

      return raw.flatMap(({ pubkey, account, program }): TokenAccount[] => {
        const info = parsedInfo(account);
        if (!info) return [];
        const mint = mintInfo.get(info.mint);
        const rentLamports =
          info.isNative && info.rentExemptReserve
            ? BigInt(info.rentExemptReserve.amount)
            : BigInt(account.lamports);
        return [
          {
            address: pubkey,
            mint: info.mint,
            amount: BigInt(info.tokenAmount.amount),
            decimals: info.tokenAmount.decimals,
            program,
            rentLamports,
            frozen: info.state === "frozen",
            extensions: readExtensions(info, mint ?? null),
            nft: {
              ...(mint && { supply: BigInt(mint.supply) }),
              hasCollectionOrEditionMetadata:
                hasEdition.has(info.mint) ||
                (mint?.extensions ?? []).some((ext) => NFT_GROUP_EXTENSIONS.has(ext.extension)),
            },
          },
        ];
      });
    },
  };
}

/**
 * What a token account's and its mint's Token-2022 extensions mean for removing the holding.
 * `mint` is null when the mint account no longer exists (it was closed). Exported for the demo
 * recording script, which reads real mints this way.
 */
export function readExtensions(
  account: Pick<ParsedTokenAccountInfo, "owner" | "closeAuthority" | "extensions">,
  mint: Pick<ParsedMintInfo, "extensions"> | null,
): TokenExtensions {
  const extensions: TokenExtensions = {};
  const closeBlockers: string[] = [];
  const burnBlockers: string[] = [];

  if (account.closeAuthority && account.closeAuthority !== account.owner) closeBlockers.push("closeAuthority");
  if (!mint) burnBlockers.push("mint closed");

  for (const { extension, state } of account.extensions ?? []) {
    if (extension === "transferFeeAmount") {
      extensions.transferFee = { withheldAmount: BigInt(String(state?.withheldAmount ?? 0)) };
    } else if (!HARMLESS_ACCOUNT_EXTENSIONS.has(extension)) {
      // e.g. confidentialTransferAccount, confidentialTransferFeeAmount, unparseableExtension
      closeBlockers.push(extension);
    }
  }

  for (const { extension, state } of mint?.extensions ?? []) {
    if (extension === "transferHook" && state?.programId) extensions.transferHook = true;
    else if (extension === "nonTransferable") extensions.nonTransferable = true;
    else if (extension === "pausableConfig" && state?.paused === true) burnBlockers.push("paused");
    else if (extension === "permissionedBurnConfig" && state?.authority) burnBlockers.push("permissioned burn");
    else if (BURN_BLOCKING_MINT_EXTENSIONS.has(extension) || !HARMLESS_MINT_EXTENSIONS.has(extension)) {
      burnBlockers.push(extension);
    }
  }

  if (closeBlockers.length > 0) extensions.closeBlockers = closeBlockers;
  if (burnBlockers.length > 0) extensions.burnBlockers = burnBlockers;
  return extensions;
}

function editionAddress(mint: Address): Address {
  const [address] = PublicKey.findProgramAddressSync(
    [
      new TextEncoder().encode("metadata"),
      METAPLEX_METADATA_PROGRAM.toBytes(),
      new PublicKey(mint).toBytes(),
      new TextEncoder().encode("edition"),
    ],
    METAPLEX_METADATA_PROGRAM,
  );
  return address.toBase58();
}

function parsedInfo<T>(account: RpcAccount<T> | null | undefined): T | undefined {
  if (!account || Array.isArray(account.data)) return undefined;
  return account.data.parsed?.info;
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}
