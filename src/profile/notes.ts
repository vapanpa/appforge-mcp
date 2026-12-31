import type { Profile } from './schema.js';
import { stripMarkdown } from './text.js';

/**
 * The App Review notes, assembled from profile facts in a fixed layout.
 * Plain text only: Apple shows markdown marks literally.
 */
export function buildReviewNotes(profile: Profile): string {
  const sections: string[][] = [];
  sections.push(['WHAT THE APP DOES', profile.about.summary.trim()]);
  if (profile.about.features.length > 0) {
    sections.push(['HOW TO REACH EACH FEATURE', ...profile.about.features.map((f) => `- ${f.name}: ${f.how}`)]);
  }
  const extra = profile.signIn.notes?.trim();
  sections.push([
    'SIGN-IN',
    profile.signIn.required
      ? `Sign in with the demo account given under Sign-In Information.${extra ? ` ${extra}` : ''}`
      : `No sign-in is needed to use the app.${extra ? ` ${extra}` : ''}`,
  ]);
  sections.push([
    'AI SERVICES',
    ...(profile.aiServices.length === 0
      ? ['This app uses no AI services.']
      : profile.aiServices.map((s) => `- ${s.name}: ${s.purpose}. Data it receives: ${s.dataSent}`)),
  ]);
  if (profile.services.length > 0) {
    sections.push(['OTHER THIRD-PARTY SERVICES', ...profile.services.map((s) => `- ${s.name}: ${s.purpose}.`)]);
  }
  if (profile.reviewNotes?.trim()) sections.push(['OTHER NOTES', profile.reviewNotes.trim()]);
  return stripMarkdown(sections.map((s) => s.join('\n')).join('\n\n'));
}

/** The notes to send: the developer's own text when they have set one, else the assembled notes. */
export function expectedReviewNotes(profile: Profile): string {
  const custom = typeof profile.customReviewNotes === 'string' ? profile.customReviewNotes.trim() : '';
  return custom || buildReviewNotes(profile);
}

/** AI services whose name does not appear in the notes. */
export function aiServicesNotMentioned(profile: Profile, notes: string): string[] {
  const lower = notes.toLowerCase();
  return profile.aiServices
    .filter((s) => !lower.includes(s.name.toLowerCase()) && !lower.includes(s.name.replace(/\s*\(.*\)\s*$/, '').toLowerCase()))
    .map((s) => s.name);
}
