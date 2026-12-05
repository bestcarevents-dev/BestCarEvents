import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * PayPal credits are granted only by /api/payment/paypal-capture, which
 * captures the order with PayPal itself and checks it against the price we
 * set. This endpoint used to grant credits from an unverified request body
 * (anyone could POST a fake "PAYMENT.CAPTURE.COMPLETED"), and it also
 * double-credited real payments, so it now only acknowledges events.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    console.log('PayPal webhook received (no action):', body?.event_type, body?.resource?.id);
  } catch {}
  return NextResponse.json({ received: true });
}
