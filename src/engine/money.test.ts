import { describe, expect, it } from "vitest";
import { formatSol, formatSolApart, formatUsd, formatUsdApprox } from "./money";

describe("formatSol", () => {
  it("shows 4 decimal places and treats losses as nothing gained", () => {
    expect(formatSol(2_026_155n)).toBe("0.0020");
    expect(formatSol(-5n)).toBe("0.0000");
  });
});

describe("formatSolApart", () => {
  it("keeps 4 decimal places when the amounts already read differently", () => {
    expect(formatSolApart([25_000_000n, 2_026_155n])).toEqual(["0.0250", "0.0020"]);
  });

  it("adds decimal places until different amounts stop reading the same", () => {
    // The real KI card: selling nets 1,962,668 lamports, burning 2,026,155; both are 0.0020 at 4 places.
    expect(formatSolApart([1_962_668n, 2_026_155n])).toEqual(["0.00196", "0.00203"]);
  });

  it("leaves equal amounts at 4 decimal places", () => {
    expect(formatSolApart([2_039_280n, 2_039_280n])).toEqual(["0.0020", "0.0020"]);
    expect(formatSolApart([-1n, 0n])).toEqual(["0.0000", "0.0000"]);
  });
});

describe("formatUsdApprox", () => {
  it("says a fraction of a cent is under a cent instead of US$0", () => {
    expect(formatUsdApprox(0.0016)).toBe("under US$0.01");
  });

  it("shows other amounts as approximately the formatted value", () => {
    expect(formatUsdApprox(0)).toBe("≈ US$0");
    expect(formatUsdApprox(-1)).toBe("≈ US$0");
    expect(formatUsdApprox(0.005)).toBe("≈ US$0.01");
    expect(formatUsdApprox(85.17)).toBe(`≈ ${formatUsd(85.17)}`);
  });
});
