import { NextRequest, NextResponse } from 'next/server';
import { adminDb, creditPurchase } from '@/lib/server/payments';
import { paypalAccessToken, paypalBase } from '@/lib/server/paypal';
import { getResendClient, buildReceiptEmail, getBrandedSender } from '@/lib/email/resend';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const { orderId, email } = await req.json();
  if (!orderId) {
    return NextResponse.json({ error: 'Missing order ID' }, { status: 400 });
  }

  try {
    // Only orders created by our own paypal-order route (at our price) can be credited.
    const orderRef = adminDb().collection('paymentOrders').doc(`paypal_${orderId}`);
    const orderSnap = await orderRef.get();
    if (!orderSnap.exists) {
      console.error('PayPal capture for unknown order:', orderId);
      return NextResponse.json({ error: 'Unknown order' }, { status: 400 });
    }
    const order = orderSnap.data() as any;

    const accessToken = await paypalAccessToken();
    const captureRes = await fetch(`${paypalBase()}/v2/checkout/orders/${orderId}/capture`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    });
    const captureData = await captureRes.json().catch(() => ({}));
    if (!captureRes.ok || captureData.status !== 'COMPLETED') {
      console.error('PayPal capture failed:', captureRes.status, captureData?.name || captureData?.status);
      return NextResponse.json({ error: 'Payment capture failed', status: captureData?.status }, { status: 400 });
    }

    const capture = captureData.purchase_units?.[0]?.payments?.captures?.[0];
    const captureId: string = capture?.id;
    const paidValue = parseFloat(capture?.amount?.value || '0');
    const paidCurrency: string = capture?.amount?.currency_code || '';
    if (paidCurrency !== order.currency || paidValue + 0.001 < Number(order.amount)) {
      console.error('PayPal amount mismatch', { orderId, paidValue, paidCurrency, expected: order.amount });
      return NextResponse.json({ error: 'Payment amount mismatch' }, { status: 400 });
    }

    const customerEmail: string = email || order.email || captureData.payer?.email_address || '';
    if (!customerEmail) {
      return NextResponse.json({ error: 'No account email for this payment' }, { status: 400 });
    }

    const { credited, userFound } = await creditPurchase({
      paymentKey: `paypal_${orderId}`,
      email: customerEmail,
      description: order.description,
      amount: paidValue,
      currency: paidCurrency,
      paymentMethod: 'PayPal',
      paymentId: captureId,
      meta: { paypalOrderId: orderId, paypalCaptureId: captureId, couponCode: order.couponCode || null },
    });
    if (!userFound) console.warn('PayPal payment: no user found for email', customerEmail);
    await orderRef.update({ status: 'captured', captureId, capturedAt: new Date() }).catch(() => {});

    if (credited) {
      try {
        const resend = getResendClient();
        const { subject, html } = buildReceiptEmail({
          to: customerEmail,
          amount: paidValue,
          currency: paidCurrency,
          description: order.description,
          paymentMethod: 'PayPal',
          paymentId: captureId,
          metadata: { paypalOrderId: orderId, paypalCaptureId: captureId },
        });
        resend.emails.send({ from: getBrandedSender(), to: [customerEmail], subject, html })
          .catch((e) => console.error('Receipt email error (PayPal capture):', e));
      } catch (emailError) {
        console.error('Error preparing receipt email (PayPal capture):', emailError);
      }
    }

    return NextResponse.json({ success: true, captureId, status: captureData.status });
  } catch (error: any) {
    console.error('PayPal capture error:', error);
    return NextResponse.json({ error: 'Failed to capture payment' }, { status: 500 });
  }
}
