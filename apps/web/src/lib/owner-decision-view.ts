/** The only decision data that Today and Marketing can render. */
export type OwnerDecisionView =
  | { state: "absent" }
  | { state: "unavailable" }
  | {
    state: "awaiting-confirmation" | "confirmed" | "earlier";
    proposal: {
      title: string;
      change: string;
      observation: string;
      case: string;
      uncertainty: string;
    };
    reason: string;
    objective: string;
    measure: string;
    unit: string;
    recordedAt: string;
    planRevision: number;
  };
