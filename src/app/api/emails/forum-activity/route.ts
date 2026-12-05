import { NextRequest, NextResponse } from 'next/server';
import { getResendClient, getBrandedSender, buildForumActivityEmail } from '@/lib/email/resend';
import { adminDb } from '@/lib/server/payments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Emails a forum post's author about a new comment/reply. The recipient is
 * looked up server-side from the post, so this can't be used to email
 * arbitrary addresses, and browsers no longer need to read other users' docs.
 */
export async function POST(req: NextRequest) {
  try {
    const { postId, actorName, kind, preview } = await req.json();
    if (!postId || !actorName || !kind) {
      return NextResponse.json({ error: 'Missing postId, actorName, or kind' }, { status: 400 });
    }
    if (kind !== 'comment' && kind !== 'reply') {
      return NextResponse.json({ error: 'Invalid kind' }, { status: 400 });
    }
    const db = adminDb();
    const post = await db.collection('forum_posts').doc(String(postId)).get();
    const ownerId = post.exists ? (post.get('author') as any)?.id : null;
    if (!ownerId) return NextResponse.json({ ok: true, skipped: 'no_owner' });
    const owner = await db.collection('users').doc(String(ownerId)).get();
    const to = owner.exists ? owner.get('email') : null;
    if (!to) return NextResponse.json({ ok: true, skipped: 'no_email' });

    const postTitle = post.get('title') || 'your post';
    const resend = getResendClient();
    const { subject, html } = buildForumActivityEmail({ to, postTitle, actorName: String(actorName).slice(0, 80), kind, preview: preview ? String(preview).slice(0, 200) : undefined });
    const result = await resend.emails.send({ from: getBrandedSender(), to: [to], subject, html });
    return NextResponse.json({ ok: true, id: (result as any)?.id || null });
  } catch (err: any) {
    console.error('POST /api/emails/forum-activity error:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
