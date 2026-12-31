/** The per-app profile kept in appforge.json at the root of the app's project. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DATA_TYPES, PURPOSES } from './privacy.js';

/** Apple's age rating questions answered with a level. */
export const AGE_RATING_LEVEL_QUESTIONS = [
  'alcoholTobaccoOrDrugUseOrReferences',
  'contests',
  'gamblingSimulated',
  'gunsOrOtherWeapons',
  'medicalOrTreatmentInformation',
  'profanityOrCrudeHumor',
  'sexualContentGraphicAndNudity',
  'sexualContentOrNudity',
  'horrorOrFearThemes',
  'matureOrSuggestiveThemes',
  'violenceCartoonOrFantasy',
  'violenceRealisticProlongedGraphicOrSadistic',
  'violenceRealistic',
] as const;
/** Apple's age rating questions answered yes or no. */
export const AGE_RATING_YESNO_QUESTIONS = [
  'advertising',
  'gambling',
  'healthOrWellnessTopics',
  'lootBox',
  'messagingAndChat',
  'parentalControls',
  'ageAssurance',
  'socialMedia',
  'socialMediaAgeRestricted',
  'unrestrictedWebAccess',
  'userGeneratedContent',
] as const;
export const AGE_RATING_QUESTIONS: readonly string[] = [...AGE_RATING_LEVEL_QUESTIONS, ...AGE_RATING_YESNO_QUESTIONS];
export const AGE_RATING_LEVELS = ['NONE', 'INFREQUENT_OR_MILD', 'FREQUENT_OR_INTENSE', 'INFREQUENT', 'FREQUENT'] as const;

const dataType = z.string().refine((v) => DATA_TYPES.includes(v), {
  error: (issue) => `"${String(issue.input)}" is not one of Apple's data types (such as "Email Address" or "Product Interaction")`,
});
const purpose = z.string().refine((v) => PURPOSES.includes(v), {
  error: (issue) => `"${String(issue.input)}" is not one of Apple's purposes (such as "Analytics" or "App Functionality")`,
});

const serviceSchema = z.looseObject({
  name: z.string().min(1),
  purpose: z.string().default(''),
  dataTypes: z.array(dataType).default([]),
  purposes: z.array(purpose).optional(),
  linkedToUser: z.boolean().default(false),
  usedForTracking: z.boolean().default(false),
  package: z.string().optional(),
});
const aiServiceSchema = serviceSchema.extend({
  /** In plain words, what is sent to the service. Goes into the review notes. */
  dataSent: z.string().default(''),
});

const ageRatingSchema = z.record(z.string(), z.union([z.boolean(), z.string()])).superRefine((value, ctx) => {
  for (const [key, answer] of Object.entries(value)) {
    if ((AGE_RATING_LEVEL_QUESTIONS as readonly string[]).includes(key)) {
      if (!(AGE_RATING_LEVELS as readonly unknown[]).includes(answer)) {
        ctx.addIssue({ code: 'custom', path: [key], message: `must be one of ${AGE_RATING_LEVELS.join(', ')}` });
      }
    } else if ((AGE_RATING_YESNO_QUESTIONS as readonly string[]).includes(key)) {
      if (typeof answer !== 'boolean') ctx.addIssue({ code: 'custom', path: [key], message: 'must be true or false' });
    } else {
      ctx.addIssue({ code: 'custom', path: [key], message: 'is not one of the age rating questions' });
    }
  }
});

export const profileSchema = z.looseObject({
  version: z.literal(1).default(1),
  bundleId: z.string().min(1),
  name: z.string().optional(),
  primaryLocale: z.string().optional(),
  about: z
    .looseObject({
      summary: z.string().default(''),
      features: z.array(z.looseObject({ name: z.string(), how: z.string() })).default([]),
    })
    .default({ summary: '', features: [] }),
  signIn: z
    .looseObject({
      required: z.boolean().nullable().default(null),
      demoUsername: z.string().optional(),
      notes: z.string().optional(),
    })
    .default({ required: null }),
  aiServices: z.array(aiServiceSchema).default([]),
  services: z.array(serviceSchema).default([]),
  encryption: z
    .looseObject({ usesNonExemptEncryption: z.boolean().nullable().default(null), reason: z.string().optional() })
    .default({ usesNonExemptEncryption: null }),
  ageRating: ageRatingSchema.default({}),
  contentRights: z.enum(['DOES_NOT_USE_THIRD_PARTY_CONTENT', 'USES_THIRD_PARTY_CONTENT']).optional(),
  release: z.enum(['manual', 'automatic', 'phased']).default('manual'),
  /** Anything else the reviewer should know; added to the end of the review notes. */
  reviewNotes: z.string().optional(),
  testflight: z
    .looseObject({
      whatToTest: z.string().default(''),
      description: z.string().optional(),
      feedbackEmail: z.string().optional(),
      privateGroup: z.string().default('Friends and Family'),
      publicGroup: z.string().default('Public Testers'),
    })
    .default({ whatToTest: '', privateGroup: 'Friends and Family', publicGroup: 'Public Testers' }),
  /** Which groups of facts the developer has confirmed, as a fingerprint of what they confirmed. */
  confirmed: z.record(z.string(), z.string()).default({}),
});

export type Profile = z.infer<typeof profileSchema>;
export type Service = z.infer<typeof serviceSchema>;
export type AiService = z.infer<typeof aiServiceSchema>;

export const GROUPS = ['aiServices', 'services', 'encryption', 'ageRating', 'signIn'] as const;
export type Group = (typeof GROUPS)[number];
export const GROUP_TITLES: Record<Group, string> = {
  aiServices: 'AI services',
  services: 'Other services and SDKs',
  encryption: 'Export compliance',
  ageRating: 'Age rating',
  signIn: 'Sign-in',
};

export function parseProfile(value: unknown, file: string): Profile {
  const result = profileSchema.safeParse(value);
  if (!result.success) throw new Error(`${file} is not a valid profile:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function fingerprint(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex').slice(0, 16);
}

function groupValue(profile: Profile, group: Group): unknown {
  if (group === 'signIn') return { required: profile.signIn.required, demoUsername: profile.signIn.demoUsername };
  return profile[group];
}

export function isConfirmed(profile: Profile, group: Group): boolean {
  return profile.confirmed[group] === fingerprint(groupValue(profile, group));
}

export function confirmGroup(profile: Profile, group: Group): Profile {
  return { ...profile, confirmed: { ...profile.confirmed, [group]: fingerprint(groupValue(profile, group)) } };
}

function words(camel: string): string {
  const spaced = camel.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function describeService(s: Service): string {
  const collects = s.dataTypes.length ? `Collects ${s.dataTypes.join(', ')}.` : 'Collects no data.';
  return `${s.name}: ${s.purpose || 'purpose not given'}. ${collects} ${s.linkedToUser ? 'Linked to the user.' : 'Not linked to the user.'} ${s.usedForTracking ? 'Used for tracking.' : 'Not used for tracking.'}`;
}

/** The facts in one group, as sentences to show the developer. */
export function describeGroup(profile: Profile, group: Group): string[] {
  switch (group) {
    case 'aiServices':
      if (profile.aiServices.length === 0) return ['The app uses no AI services.'];
      return profile.aiServices.map(
        (s) => `${s.name}: ${s.purpose || 'purpose not given'}. It receives: ${s.dataSent || 'not filled in yet'}`,
      );
    case 'services':
      if (profile.services.length === 0) return ['The app uses no other third-party services that collect data.'];
      return profile.services.map(describeService);
    case 'encryption': {
      const { usesNonExemptEncryption: uses, reason } = profile.encryption;
      if (uses === null) return ['The export compliance question is not answered yet.'];
      return [`The app ${uses ? 'uses' : 'does not use'} non-exempt encryption${reason ? ` (${reason})` : ''}.`];
    }
    case 'signIn':
      if (profile.signIn.required === null) return ['Whether reviewers need to sign in is not answered yet.'];
      if (!profile.signIn.required) return ['Reviewers do not need to sign in.'];
      return [`Reviewers need to sign in. Demo account username: ${profile.signIn.demoUsername ?? 'not set'}.`];
    case 'ageRating': {
      const answers = profile.ageRating;
      const missing = AGE_RATING_QUESTIONS.filter((q) => answers[q] === undefined);
      const notable = AGE_RATING_QUESTIONS.filter((q) => answers[q] !== undefined && answers[q] !== 'NONE' && answers[q] !== false);
      const lines = notable.map((q) => {
        const a = answers[q];
        return `${words(q)}: ${typeof a === 'boolean' ? 'yes' : String(a).toLowerCase().replace(/_/g, ' ')}`;
      });
      if (missing.length === AGE_RATING_QUESTIONS.length) return ['No age rating questions are answered yet.'];
      if (missing.length > 0) lines.push(`${missing.length} age rating questions are not answered yet.`);
      if (notable.length === 0 && missing.length === 0) {
        return [`All ${AGE_RATING_QUESTIONS.length} age rating questions are answered "none" or "no".`];
      }
      if (missing.length === 0) lines.push('Every other age rating question is answered "none" or "no".');
      return lines;
    }
  }
}
