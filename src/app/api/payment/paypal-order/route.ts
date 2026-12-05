import { NextRequest, NextResponse } from 'next/server';
import { adminDb, quote } from '@/lib/server/payments';
import { paypalAccessToken, paypalBase } from '@/lib/server/paypal';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  // The client-supplied amount is ignored: the price is decided here.
  const { description, couponCode, email } = await req.json();
  if (!description) {
    return NextResponse.json({ error: 'Missing description' }, { status: 400 });
  }

  try {
    const q = await quote(String(description), couponCode ? String(couponCode) : undefined);
    if (!q) return NextResponse.json({ error: 'Unknown product' }, { status: 400 });
    if (q.finalAmount <= 0) return NextResponse.json({ error: 'Invalid amount' }, { status: 400 });

    const accessToken = await paypalAccessToken();
    const value = q.finalAmount.toFixed(2);
    const orderRes = await fetch(`${paypalBase()}/v2/checkout/orders`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [
          {
            amount: { currency_code: 'EUR', value },
            description,
          },
        ],
        application_context: {
          return_url: `${process.env.NEXT_PUBLIC_BASE_URL}/advertise/dashboard?success=1`,
          cancel_url: `${process.env.NEXT_PUBLIC_BASE_URL}/advertise/dashboard?canceled=1`,
        },
      }),
    });

    if (!orderRes.ok) {
      console.error('PayPal order creation failed (HTTP):', orderRes.status, await orderRes.text().catch(() => ''));
      return NextResponse.json({ error: 'Failed to create PayPal order' }, { status: 500 });
    }
    const orderData = await orderRes.json();
    if (!orderData.id) {
      console.error('PayPal order creation failed:', orderData);
      return NextResponse.json({ error: 'Failed to create PayPal order' }, { status: 500 });
    }

    // Remember what this order is for, so capture only credits orders we created at our price.
    await adminDb().collection('paymentOrders').doc(`paypal_${orderData.id}`).set({
      provider: 'paypal',
      orderId: orderData.id,
      description,
      amount: q.finalAmount,
      listPrice: q.listPrice,
      currency: 'EUR',
      couponCode: couponCode || null,
      email: email || null,
      createdAt: new Date(),
    });

    return NextResponse.json({
      orderId: orderData.id,
      amount: q.finalAmount,
      approvalUrl: orderData.links?.find((link: any) => link.rel === 'approve')?.href,
    });
  } catch (error: any) {
    console.error('PayPal order creation error:', error);
    return NextResponse.json({ error: 'Failed to create PayPal order' }, { status: 500 });
  }
}
