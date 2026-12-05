import { doc, runTransaction, type DocumentReference, type Firestore } from "firebase/firestore";

export type ListingCreditKey = "standardListingRemaining" | "featuredListingRemaining";

/**
 * Number of usable credits on a user doc. Missing, non-numeric or negative
 * values count as 0. (Previously `undefined <= 0` evaluated to false, which let
 * users without the field feature listings for free.)
 */
export function listingCreditCount(userDoc: any, key: ListingCreditKey): number {
  const n = Number(userDoc?.[key]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function hasListingCredit(userDoc: any, key: ListingCreditKey): boolean {
  return listingCreditCount(userDoc, key) > 0;
}

/**
 * Spends one credit and features the listing in a single transaction,
 * re-reading the server value so stale client state, missing fields or double
 * clicks can't create credit. Firestore rules check that the credit drops by
 * exactly one in the same write that sets `featured`. Returns false (and
 * changes nothing) when no credit is available.
 */
export async function consumeListingCredit(
  db: Firestore,
  uid: string,
  key: ListingCreditKey,
  listingRef: DocumentReference,
  featureData: Record<string, any>
): Promise<boolean> {
  const userRef = doc(db, "users", uid);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(userRef);
    const available = listingCreditCount(snap.exists() ? snap.data() : null, key);
    if (available <= 0) return false;
    tx.update(userRef, { [key]: available - 1 });
    tx.update(listingRef, featureData);
    return true;
  });
}

function toMillis(value: any): number | null {
  if (!value) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * True when a listing should currently appear as featured: flagged featured
 * and its paid period (feature_end) has not run out. Listings featured by an
 * admin without an end date stay featured.
 */
export function isFeatureActive(item: any, now: number = Date.now()): boolean {
  if (item?.featured !== true) return false;
  const end = toMillis(item.feature_end);
  return end === null || end > now;
}
