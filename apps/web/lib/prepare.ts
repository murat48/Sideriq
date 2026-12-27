"use client";
import { useAct } from "./act";
import { D } from "./config";
import { DEFAULT_WITHDRAW_LIMITS, evmSpendLimit, policyAllows, policyWithRecipient } from "./evmAccount";
import { GAIN_CALLS } from "./gains";
import { accountStatus, addTrustlines, missingTrust } from "./onboard";
import type { Product } from "./products";
import { useWallet } from "./wallet";

/** Before the first shared gain: the account's own policy, or a wallet's trustlines, must allow both assets to move. */
export function usePrepareGain(P: Product) {
  const w = useWallet();
  const act = useAct();
  return async (who: string, paysAsset: boolean, st: (m: string) => void) => {
    if (w.actAs !== "wallet") {
      const [calls, lim] = await Promise.all([policyAllows(who, D.gain_share, GAIN_CALLS), paysAsset ? evmSpendLimit(who, P.token) : null]);
      const base = DEFAULT_WITHDRAW_LIMITS[P.id];
      const add = paysAsset && !lim && base ? { token: P.token, ...base } : undefined;
      if (!calls || add) await act(who, "set_policy", [await policyWithRecipient(who, D.gain_share, add, GAIN_CALLS)], (m) => st("Allow shared gains on your account: " + m));
    } else if (w.address) {
      const need = missingTrust(await accountStatus(w.address), true).filter((a) => a.getCode() === P.id || a.getCode() === "TESTUSD");
      if (need.length) await addTrustlines(w.address, w.sign, need, (m) => st(`Allow ${need.map((a) => a.getCode()).join(" and ")} on your account: ` + m));
    }
  };
}
