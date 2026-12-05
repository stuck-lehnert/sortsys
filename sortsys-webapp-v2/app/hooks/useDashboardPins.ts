import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { dashboardPreferences } from "~/lib/client";
import { listenCryptoSession, unlockedAccount } from "~/lib/crypto/session";
import type { DashboardPin } from "~/lib/data/personalHistoryData";
import { useSessionInfo } from "./useSessionInfo";

export function useDashboardPins() {
  const account = useSyncExternalStore(
      listenCryptoSession,
      unlockedAccount,
      () => null,
    ),
    session = useSessionInfo();
  const [state, setState] = useState<{
    account: typeof account;
    rows: DashboardPin[];
    error: boolean;
  } | null>(null);
  const revision = useRef(0),
    writeFailure = useRef<typeof account>(null);
  useEffect(() => {
    if (!account || account.vault.subject !== `user:${session.user.id}`) return;
    let active = true;
    revision.current++;
    const live = () => {
      if (!active || account !== unlockedAccount())
        throw new Error("Account changed");
    };
    const reload = () => {
      const expected = ++revision.current;
      void dashboardPreferences
        .get()
        .then((rows) => {
          live();
          if (expected === revision.current)
            setState({ account, rows, error: writeFailure.current === account });
        })
        .catch(() => {
          if (
            active &&
            expected === revision.current &&
            account === unlockedAccount()
          )
            setState((current) => ({
              account,
              rows: current?.account === account ? current.rows : [],
              error: true,
            }));
        });
    };
    const stop = dashboardPreferences.listen(reload);
    reload();
    return () => {
      active = false;
      revision.current++;
      stop();
    };
  }, [account, session.user.id]);
  async function run(operation: () => Promise<void>) {
    const expected = account;
    if (!expected || expected !== unlockedAccount()) return;
    try {
      await operation();
      if (expected !== unlockedAccount()) return;
      writeFailure.current = null;
      const version = ++revision.current,
        rows = await dashboardPreferences.get();
      if (expected === unlockedAccount() && version === revision.current)
        setState({ account: expected, rows, error: false });
    } catch {
      if (expected === unlockedAccount()) {
        writeFailure.current = expected;
        revision.current++;
        setState((current) => ({
          account: expected,
          rows: current?.account === expected ? current.rows : [],
          error: true,
        }));
      }
    }
  }
  return {
    rows:
      account?.vault.subject === `user:${session.user.id}` && state?.account === account
        ? (state?.rows ?? [])
        : [],
    error: state?.account === account && state.error,
    pin: (value: DashboardPin) =>
      run(() =>
        dashboardPreferences.pin({
          path: value.path,
          title: value.title,
          visitedAt: value.visitedAt,
        }),
      ),
    unpin: (path: string) => run(() => dashboardPreferences.unpin(path)),
    move: (value: {
      path: string;
      target?: string;
      after?: boolean;
      offset?: number;
    }) => run(() => dashboardPreferences.move(value)),
  };
}
