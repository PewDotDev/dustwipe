/**
 * Real wallet reader: reads the owner's token accounts from a Solana RPC
 * (`NEXT_PUBLIC_RPC_URL`) under both the Token program and Token-2022, using
 * `jsonParsed` encoding. Plain JSON-RPC over fetch, so it runs in the browser
 * and on the server alike.
 */
import { PublicKey } from "@solana/web3.js";
import type { Address, TokenAccount, TokenExtensions, WalletReader } from "@/engine";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const METAPLEX_METADATA_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
/** getMultipleAccounts accepts at most 100 addresses per call. */
const MAX_ACCOUNTS_PER_CALL = 100;

/**
 * Token-2022 extensions that never stop Dustwipe from burning and closing.
 * Anything not listed here, or listed in the blocking checks below, makes the holding Keep only.
 */
const HARMLESS_ACCOUNT_EXTENSIONS = new Set([
  "immutableOwner",
  "transferFeeAmount", // withheld fees are moved to the mint first
  "memoTransfer", // only affects incoming transfers
  "cpiGuard", // only restricts closing through CPI; Dustwipe closes at the top level
  "nonTransferableAccount",
  "transferHookAccount",
  "pausableAccount", // the mint's pausableConfig says whether it is paused
]);
const HARMLESS_MINT_EXTENSIONS = new Set([
  "transferFeeConfig",
  "mintCloseAuthority",
  "confidentialTransferMint",
  "confidentialTransferFeeConfig",
  "confidentialMintBurn",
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
  "pausableConfig", // blocking only when paused, checked below
]);
/** Mint extensions that mark a Token-2022 NFT collection or collection member. */
const NFT_GROUP_EXTENSIONS = new Set(["tokenGroup", "tokenGroupMember", "groupPointer", "groupMemberPointer"]);

interface ParsedExtension {
  extension: string;
  state?: Record<string, unknown>;
}

interface ParsedTokenAccountInfo {
  mint: Address;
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
    if (!response.ok) throw new Error(`RPC ${method} failed: HTTP ${response.status}`);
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
            extensions: readExtensions(info.extensions ?? [], mint?.extensions ?? []),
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

function readExtensions(accountExtensions: ParsedExtension[], mintExtensions: ParsedExtension[]): TokenExtensions {
  const extensions: TokenExtensions = {};
  const closeBlockers: string[] = [];

  for (const { extension, state } of accountExtensions) {
    if (extension === "transferFeeAmount") {
      extensions.transferFee = { withheldAmount: BigInt(String(state?.withheldAmount ?? 0)) };
    } else if (!HARMLESS_ACCOUNT_EXTENSIONS.has(extension)) {
      // e.g. confidentialTransferAccount, confidentialTransferFeeAmount, unparseableExtension
      closeBlockers.push(extension);
    }
  }

  for (const { extension, state } of mintExtensions) {
    if (extension === "transferHook" && state?.programId) extensions.transferHook = true;
    else if (extension === "nonTransferable") extensions.nonTransferable = true;
    else if (extension === "pausableConfig" && state?.paused === true) closeBlockers.push("pausableConfig (paused)");
    else if (!HARMLESS_MINT_EXTENSIONS.has(extension)) closeBlockers.push(extension);
  }

  if (closeBlockers.length > 0) extensions.closeBlockers = closeBlockers;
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
