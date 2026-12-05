import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { creditPurchase, PRODUCTS } from '@/lib/server/payments';
import { getResendClient, buildReceiptEmail, getBrandedSender } from '@/lib/email/resend';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2022-11-15',
});

export async function POST(req: NextRequest) {
  const sig = req.headers.get('stripe-signature');
  const buf = await req.arrayBuffer();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(Buffer.from(buf), sig!, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch (err: any) {
    console.error('Stripe webhook signature error:', err.message);
    return NextResponse.json({ error: `Webhook Error: ${err.message}` }, { status: 400 });
  }

  if (event.type !== 'checkout.session.completed') {
    return NextResponse.json({ received: true });
  }

  const session = event.data.object as Stripe.Checkout.Session;
  const email = session.customer_email || session.metadata?.email;
  const description = session.metadata?.description || '';
  if (!email || !description) {
    console.error('Stripe session missing email or description', session.id);
    return NextResponse.json({ error: 'Missing email or description in session.' }, { status: 400 });
  }
  if (!PRODUCTS[description]) {
    console.error('Unknown product description:', description);
    return NextResponse.json({ error: 'Unknown product description.' }, { status: 400 });
  }
  if (session.payment_status !== 'paid') {
    console.warn('Stripe session not paid, skipping credit', session.id, session.payment_status);
    return NextResponse.json({ received: true, skipped: 'not_paid' });
  }

  const amount = session.amount_total ? session.amount_total / 100 : 0;
  const currency = session.currency?.toUpperCase() || 'EUR';
  // Sessions are created server-side at our price; double-check the charged amount anyway.
  const expected = Number(session.metadata?.finalAmount);
  if (Number.isFinite(expected) && amount + 0.001 < expected) {
    console.error('Stripe amount mismatch', { id: session.id, amount, expected });
    return NextResponse.json({ error: 'Amount mismatch' }, { status: 400 });
  }

  try {
    const { credited, userFound } = await creditPurchase({
      paymentKey: `stripe_${session.id}`,
      email,
      description,
      amount,
      currency,
      paymentMethod: 'Stripe',
      paymentId: session.id,
      meta: { stripeSessionId: session.id, couponCode: session.metadata?.couponCode || null },
    });
    if (!userFound) console.warn('Stripe payment: user not found for email', email);

    if (credited) {
      try {
        const resend = getResendClient();
        const { subject, html } = buildReceiptEmail({
          to: email,
          amount,
          currency,
          description,
          paymentMethod: 'Stripe',
          paymentId: session.id,
          metadata: {
            stripeSessionId: session.id,
            stripePaymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : (session.payment_intent as any)?.id || null,
          },
        });
        resend.emails.send({ from: getBrandedSender(), to: [email], subject, html })
          .catch((e) => console.error('Receipt email error (Stripe):', e));
      } catch (emailError) {
        console.error('Error preparing receipt email (Stripe):', emailError);
      }
    }
    return NextResponse.json({ received: true, credited });
  } catch (err) {
    console.error('Stripe webhook Firestore error:', err);
    return NextResponse.json({ error: 'Firestore error' }, { status: 500 });
  }
}
