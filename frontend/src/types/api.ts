/** API-aligned shapes (SENTIENT_MVP_SPEC_GAP §6 shared types). */

export type SignalRow = {
  id: string;
  connector_id: string;
  title: string;
  body: string;
  fetched_at: string;
  classified: boolean;
  classification_label?: string | null;
  confidence?: string | null;
  matched_keywords: string;
};
