import { getAdmin } from '@/lib/firebase-admin';

/**
 * Server-side source of truth for what can be bought, what it costs and what
 * it credits. Prices are read from settings/pricing (editable in the admin
 * Pricing page) with the same fallbacks the pages use. The browser never
 * decides the amount charged or the credit granted.
 */
type CreditMap = Record<string, number>;

interface Product {
  priceKey?: string;      // path in settings/pricing
  fallbackEUR: number;
  couponCategory: 'listings' | 'banner' | 'newsletter' | 'cars' | 'partners' | 'packages';
  credits: CreditMap;     // numeric fields to increment on the user doc
  extra?: () => Record<string, any>;
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export const PRODUCTS: Record<string, Product> = {
  'Homepage Banner (All Pages + Category)': { priceKey: 'banner.homepage', fallbackEUR: 6000, couponCategory: 'banner', credits: { homepageBannerRemaining: 1 } },
  'Category Page Banner': { priceKey: 'banner.category', fallbackEUR: 2500, couponCategory: 'banner', credits: { categoryBannerRemaining: 1 } },
  'Featured Listing': { priceKey: 'listings.featured', fallbackEUR: 4800, couponCategory: 'listings', credits: { featuredListingRemaining: 1 } },
  'Standard Listing': { priceKey: 'listings.standard', fallbackEUR: 400, couponCategory: 'listings', credits: { standardListingRemaining: 1 } },
  'Premium Mention': { priceKey: 'newsletter.premium', fallbackEUR: 600, couponCategory: 'newsletter', credits: { premiumNewsletterRemaining: 1 } },
  'Standard Mention': { priceKey: 'newsletter.standard', fallbackEUR: 400, couponCategory: 'newsletter', credits: { standardNewsletterRemaining: 1 } },
  'Gold Package': {
    priceKey: 'dashboard.packages.Gold.eur', fallbackEUR: 15300, couponCategory: 'packages',
    credits: { goldPackage: 1, homepageBannerRemaining: 1, featuredListingRemaining: 1, premiumNewsletterRemaining: 12 },
  },
  'Silver Package': {
    priceKey: 'dashboard.packages.Silver.eur', fallbackEUR: 10800, couponCategory: 'packages',
    credits: { silverPackage: 1, categoryBannerRemaining: 1, featuredListingRemaining: 1, standardNewsletterRemaining: 12 },
  },
  'Gold Partner': {
    fallbackEUR: 3000, couponCategory: 'partners',
    credits: { partnerGoldPackage: 1, categoryBannerRemaining: 2, homepageBannerRemaining: 1, featuredListingRemaining: 1, premiumNewsletterRemaining: 12 },
    extra: () => ({ goldPartner: true, partnerStart: new Date(), partnerEnd: new Date(Date.now() + YEAR_MS) }),
  },
  'Silver Partner': {
    fallbackEUR: 2000, couponCategory: 'partners',
    credits: { partnerSilverPackage: 1, categoryBannerRemaining: 2, featuredListingRemaining: 1, standardNewsletterRemaining: 12 },
    extra: () => ({ silverPartner: true, partnerStart: new Date(), partnerEnd: new Date(Date.now() + YEAR_MS) }),
  },
  'Basic Listing': { priceKey: 'cars.basic', fallbackEUR: 42, couponCategory: 'cars', credits: { cars_basicListing: 1 } },
  'Enhanced Listing': { priceKey: 'cars.enhanced', fallbackEUR: 74, couponCategory: 'cars', credits: { cars_enhancedListing: 1 } },
  'Premium Listing': { priceKey: 'cars.premium', fallbackEUR: 107, couponCategory: 'cars', credits: { cars_premiumListing: 1 } },
  'Exclusive Banner Placement': { priceKey: 'cars.exclusiveBanner', fallbackEUR: 161, couponCategory: 'cars', credits: { cars_exclusiveBanner: 1 } },
  'Featured in Newsletters': { priceKey: 'cars.newsletterFeature', fallbackEUR: 53, couponCategory: 'cars', credits: { cars_newsletterFeature: 1 } },
  'Car Auction Listing': { priceKey: 'cars.auction', fallbackEUR: 161, couponCategory: 'cars', credits: { cars_auctionListing: 1 } },
};

export function adminDb() {
  return getAdmin().firestore();
}

function readPath(obj: any, path: string): any {
  return path.split('.').reduce((cur, p) => (cur && typeof cur === 'object' ? cur[p] : undefined), obj);
}

function toMillis(v: any): number | null {
  if (!v) return null;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

export async function getListPrice(description: string): Promise<number | null> {
  const product = PRODUCTS[description];
  if (!product) return null;
  if (product.priceKey) {
    const snap = await adminDb().collection('settings').doc('pricing').get();
    const v = Number(readPath(snap.exists ? snap.data() : {}, product.priceKey));
    if (Number.isFinite(v) && v > 0) return v;
  }
  return product.fallbackEUR;
}

/** Applies a coupon server-side. Unknown/invalid coupons leave the price unchanged. */
export async function applyCoupon(amount: number, couponCode: string | undefined, category: string | undefined): Promise<number> {
  if (!couponCode) return amount;
  const snap = await adminDb().collection('coupons')
    .where('code', '==', String(couponCode).toUpperCase())
    .where('active', '==', true)
    .limit(1).get();
  if (snap.empty) return amount;
  const c = snap.docs[0].data() as any;
  const now = Date.now();
  const starts = toMillis(c.startsAt);
  const expires = toMillis(c.expiresAt);
  const cats: string[] = Array.isArray(c.categories) ? c.categories : [];
  const ok = (starts === null || now >= starts)
    && (expires === null || now <= expires)
    && (typeof c.maxUses !== 'number' || (typeof c.used === 'number' ? c.used : 0) < c.maxUses)
    && (typeof c.minimumAmount !== 'number' || amount >= c.minimumAmount)
    && (cats.length === 0 || (!!category && cats.includes(category)));
  if (!ok) return amount;
  const val = Number(c.value) || 0;
  const discount = c.type === 'percent' ? Math.min((amount * val) / 100, Number(c.maxDiscount) || Infinity) : val;
  return Math.max(0, Math.round((amount - discount) * 100) / 100);
}

/** Price the server will charge for a product, after any valid coupon. */
export async function quote(description: string, couponCode?: string) {
  const list = await getListPrice(description);
  if (list === null) return null;
  const finalAmount = await applyCoupon(list, couponCode, PRODUCTS[description].couponCategory);
  return { listPrice: list, finalAmount };
}

/**
 * Credits the purchase to the user with this email exactly once per payment
 * (keyed by paymentKey) and records it in `payments`. Returns false when the
 * payment was already processed.
 */
export async function creditPurchase(opts: {
  paymentKey: string;           // e.g. stripe_<sessionId>, paypal_<orderId>
  email: string;
  description: string;
  amount: number;
  currency: string;
  paymentMethod: 'Stripe' | 'PayPal';
  paymentId: string;
  meta?: Record<string, any>;
}): Promise<{ credited: boolean; userFound: boolean }> {
  const admin = getAdmin();
  const db = admin.firestore();
  const product = PRODUCTS[opts.description];
  if (!product) throw new Error(`Unknown product: ${opts.description}`);

  const users = await db.collection('users').where('email', '==', opts.email).limit(1).get();
  const userRef = users.empty ? null : users.docs[0].ref;
  const paymentRef = db.collection('payments').doc(opts.paymentKey);

  const credited = await db.runTransaction(async (tx) => {
    const existing = await tx.get(paymentRef);
    if (existing.exists) return false;
    if (userRef) {
      const update: Record<string, any> = {};
      for (const [k, n] of Object.entries(product.credits)) update[k] = admin.firestore.FieldValue.increment(n);
      Object.assign(update, product.extra ? product.extra() : {});
      tx.update(userRef, update);
    }
    tx.set(paymentRef, {
      amount: opts.amount,
      currency: opts.currency,
      description: opts.description,
      customerEmail: opts.email,
      paymentMethod: opts.paymentMethod,
      status: 'completed',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      paymentId: opts.paymentId,
      creditedUserId: userRef ? userRef.id : null,
      ...(opts.meta || {}),
    });
    return true;
  });

  if (credited) {
    try {
      await db.collection('notifications').add({
        type: 'payment',
        title: 'New Payment Received',
        message: `Payment of ${opts.amount} ${opts.currency} for ${opts.description} from ${opts.email}`,
        status: 'unread',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        userEmail: opts.email,
        relatedId: opts.paymentId,
        data: { amount: opts.amount, description: opts.description, paymentMethod: opts.paymentMethod, paymentId: opts.paymentId },
      });
    } catch (e) {
      console.error('Payment notification failed:', e);
    }
  }
  return { credited, userFound: !!userRef };
}
