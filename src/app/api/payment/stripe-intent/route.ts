import { NextRequest, NextResponse } from 'next/server';
// @ts-ignore
import Stripe from 'stripe';
import { quote } from '@/lib/server/payments';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2022-11-15',
});

export async function POST(req: NextRequest) {
  const { description, couponCode } = await req.json();
  if (!description) {
    return NextResponse.json({ error: 'Missing description' }, { status: 400 });
  }
  try {
    // Price is decided server-side; the client-supplied amount is ignored.
    const q = await quote(String(description), couponCode ? String(couponCode) : undefined);
    if (!q || q.finalAmount <= 0) return NextResponse.json({ error: 'Unknown product' }, { status: 400 });
    const amount = q.finalAmount;
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(amount * 100), // amount in cents
      currency: 'eur',
      description,
      payment_method_types: ['card'],
    });
    return NextResponse.json({ clientSecret: paymentIntent.client_secret });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
} 