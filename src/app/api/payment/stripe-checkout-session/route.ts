import { NextRequest, NextResponse } from 'next/server';
// @ts-ignore
import Stripe from 'stripe';
import { quote } from '@/lib/server/payments';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2022-11-15',
});

export async function POST(req: NextRequest) {
  const { amount, description, email, returnUrl, couponCode, category } = await req.json();
  if (!description || !email) {
    return NextResponse.json({ error: 'Missing description or email' }, { status: 400 });
  }
  
  // Default return URL if not provided
  const defaultReturnUrl = `${process.env.NEXT_PUBLIC_BASE_URL}/advertise/dashboard`;
  const baseReturnUrl = returnUrl || defaultReturnUrl;
  
  try {
    // The client-supplied amount is ignored: the price is decided server-side.
    const q = await quote(String(description), couponCode ? String(couponCode) : undefined);
    if (!q) return NextResponse.json({ error: 'Unknown product' }, { status: 400 });
    const finalAmount = q.finalAmount;
    if (finalAmount <= 0) return NextResponse.json({ error: 'Invalid amount' }, { status: 400 });
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'eur',
            product_data: { name: description },
            unit_amount: Math.round(finalAmount * 100),
          },
          quantity: 1,
        },
      ],
      mode: 'payment',
      customer_email: email,
      metadata: {
        email,
        description,
        returnUrl: baseReturnUrl,
        couponCode: couponCode || '',
        category: category || '',
        originalAmount: String(q.listPrice),
        finalAmount: String(finalAmount),
      },
      success_url: `${baseReturnUrl}?success=1&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseReturnUrl}?canceled=1`,
    });
    return NextResponse.json({ url: session.url });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
} 