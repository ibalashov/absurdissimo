"use client";

import { useCallback, useEffect, useState } from "react";
import type { PairSummary } from "./api";
import { fetchAdminPairs, updateAdminActivePair } from "./admin";

interface UseAdminPairOptions {
  sourceLanguage?: string;
  readUrl?: boolean;
}

export interface AdminPairState {
  pairs: PairSummary[] | null;
  pair: string;
  activePair: string | null;
  setPair: (pair: string) => void;
  error: string | null;
}

// Shared source of truth for every admin pair selector. A valid URL pair wins
// for this mount, then the server-stored active pair and finally the first
// eligible pair. Only an explicit selector change writes the preference.
export function useAdminPair(
  options: UseAdminPairOptions = {},
): AdminPairState {
  const { sourceLanguage, readUrl = true } = options;
  const [pairs, setPairs] = useState<PairSummary[] | null>(null);
  const [pair, setPairState] = useState("");
  const [activePair, setActivePair] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAdminPairs().then(
      (data) => {
        if (cancelled) return;
        const eligible = sourceLanguage
          ? data.pairs.filter((item) => item.source_language === sourceLanguage)
          : data.pairs;
        const urlPair = readUrl
          ? new URLSearchParams(window.location.search).get("pair")
          : null;
        const initial =
          (urlPair && eligible.some((item) => item.pair === urlPair)
            ? urlPair
            : null) ??
          (data.active_pair &&
          eligible.some((item) => item.pair === data.active_pair)
            ? data.active_pair
            : null) ??
          eligible[0]?.pair ??
          "";
        setPairs(eligible);
        setActivePair(data.active_pair);
        setPairState((current) => current || initial);
        setError(null);
      },
      (reason: unknown) => {
        if (cancelled) return;
        setPairs(null);
        setError(
          reason instanceof Error ? reason.message : "Something went wrong.",
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [readUrl, sourceLanguage]);

  const setPair = useCallback((next: string) => {
    setPairState(next);
    setActivePair(next);
    if (next) void updateAdminActivePair(next).catch(() => {});
  }, []);

  return { pairs, pair, activePair, setPair, error };
}
