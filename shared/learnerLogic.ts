import type {
  AdvisoryRigor,
  AssistantModelLabel,
  ChatMessage,
  ChatModelId,
  PreAnswerDecisionPlan,
  QuestionItem,
  ReinterpretationOperation,
  ResponseStance,
  ResponseStyle,
  RetrievalCapacity,
  RetrievalMode,
  RetrievedQuestionMatch,
  RetrievedStateMatch,
  StateItem,
  StateScope,
  StateSourceType,
  StateStance,
  SteeringPreset,
  Textbook,
  ThinkingLevel,
} from './types.ts';
import {
  STATE_SCOPES,
  STATE_SOURCE_TYPES,
  STATE_STANCES,
  auditScopeContamination,
  evaluateTextbookBridge,
  normalizeSubjectPaths,
  normalizeTagList,
} from './tagging.ts';
import { isQuestionDue } from './spacedRepetition.ts';

export const STRICT_THRESHOLD = 0.68;
export const CREATIVE_THRESHOLD = 0.42;
export const FULL_PROFILE_THRESHOLD = 0.72;
export const DECISION_BATCH_LIMIT = 1_000;
export const MAX_OPERATING_RULES_LEN = 1200;

export interface RawDecisionNoulAnswer {
  type?: 'noul';
  noul?: number;
  confidence?: number;
}

export interface RawDecisionChoiceAnswer {
  type?: 'choice';
  choice?: string;
  confidence?: number;
  probabilities?: Record<string, number>;
}

export function detectReplyLanguage(chat: ChatMessage[]): 'Persian' | 'English' {
  const userTurns = chat.filter((m) => m.role === 'user');
  for (let i = userTurns.length - 1; i >= 0; i -= 1) {
    const text = userTurns[i].text.trim();
    if (!text) continue;
    if (i === userTurns.length - 1) {
      if (/\b(in persian|in farsi|speak persian|speak farsi|به فارسی|فارسی بگو|فارسی بنویس)\b/i.test(text)) {
        return 'Persian';
      }
      if (/\b(in english|speak english|انگلیسی بگو|انگلیسی بنویس|به انگلیسی)\b/i.test(text)) {
        return 'English';
      }
    }
    const persianChars = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
    const latinChars = (text.match(/[A-Za-z]/g) ?? []).length;
    if (persianChars > 0) return 'Persian';
    if (latinChars > 0) return 'English';
  }
  return 'English';
}

export function normalizeChatModelId(_raw: unknown): ChatModelId {
  return 'deepseek-v4.1-flash-1214';
}

export function getModelDisplayLabel(_modelId: ChatModelId): AssistantModelLabel {
  return 'DeepSeek V4.1 Flash 1214';
}

export function normalizeSteeringPreset(raw: unknown): SteeringPreset {
  const allowed: SteeringPreset[] = [
    'auto',
    'workshop_study',
    'strict_critic',
    'concise_executive',
    'supportive',
  ];
  return allowed.includes(raw as SteeringPreset) ? (raw as SteeringPreset) : 'auto';
}

export function normalizeOperatingRules(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, MAX_OPERATING_RULES_LEN);
}

/**
 * Formats Active Chat + Active Textbook metadata (NOT duplicating full textbook body into Decision 2
 * unnecessarily, though passing headings/paths so Decision 2 bridges My State accurately).
 */
export function buildDecisionInput(
  activeChat: ChatMessage[],
  activeTextbook: Textbook | null,
  preferenceItems: StateItem[] = [],
): string {
  const recent = activeChat.slice(-14);
  const transcript = recent
    .map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${m.text.trim().slice(0, 1200)}`)
    .join('\n\n');

  const tbHeader = activeTextbook
    ? [
        `ACTIVE TEXTBOOK: ${activeTextbook.title}`,
        `ACTIVE TEXTBOOK EXCERPT (for relevance check only — full textbook goes verbatim to Main LLM):`,
        activeTextbook.content.slice(0, 2800),
      ].join('\n')
    : 'ACTIVE TEXTBOOK: None (open conversation with LLM State + My State)';

  const prefsBlock =
    preferenceItems.length > 0
      ? [
          'USER STYLE & INTERACTION PREFERENCES (from My State — honor these when deciding style, stance, rigor, and depth):',
          ...preferenceItems.slice(0, 20).map((p) => `- [${p.scope}/${p.stance}] ${p.text}`),
        ].join('\n')
      : '';

  return [tbHeader, prefsBlock, `RECENT ACTIVE CHAT:\n${transcript || '(empty)'}`]
    .filter(Boolean)
    .join('\n\n');
}

/** Builds per-item Decision 2 noul questions reading the raw My State text directly without confusing tags. */
export function buildStateDecisionQuestionBatches(
  items: StateItem[],
  activeTextbook: Textbook | null,
): Array<Record<string, { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }>> {
  const batches: Array<
    Record<string, { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }>
  > = [];
  let current: Record<
    string,
    { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }
  > = {};
  let count = 0;

  const tbContext = activeTextbook
    ? `or the active textbook "${activeTextbook.title}"`
    : 'with no textbook active';

  for (const item of items) {
    if (count >= DECISION_BATCH_LIMIT) {
      batches.push(current);
      current = {};
      count = 0;
    }

    current[`st_${item.id}`] = {
      type: 'noul',
      instructions:
        `Read this My State note and judge whether it is relevant for tailoring the assistant's reply to the current conversation ${tbContext}:\n"${item.text}"`,
      criteria: {
        true_description:
          'Directly relevant to the current question, or reveals a learning gap, blind spot, strength, preference, dislike, or related past experience that meaningfully shapes the answer.',
        false_description:
          'Unrelated topic with no meaningful connection to the current question or active textbook.',
      },
    };
    count += 1;
  }

  if (count > 0) {
    batches.push(current);
  }
  return batches;
}

/**
 * Builds per-question Decision 2 noul questions by reading each question prompt directly
 * so tags do not confuse relevance scoring.
 */
export function buildQuestionDecisionQuestionBatches(
  questions: QuestionItem[],
  activeTextbook: Textbook | null,
): Array<Record<string, { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }>> {
  const batches: Array<
    Record<string, { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }>
  > = [];
  let current: Record<
    string,
    { type: 'noul'; instructions: string; criteria: { true_description: string; false_description: string } }
  > = {};
  let count = 0;

  const tbContext = activeTextbook
    ? `or active textbook "${activeTextbook.title}"`
    : 'with no textbook active';

  for (const q of questions) {
    if (count >= DECISION_BATCH_LIMIT) {
      batches.push(current);
      current = {};
      count = 0;
    }

    current[`ql_${q.id}`] = {
      type: 'noul',
      instructions:
        `Read this Question Bank card and judge whether it is relevant to the current conversation ${tbContext}:\n"${q.prompt}"`,
      criteria: {
        true_description:
          'Directly tests or bridges a concept being discussed right now or closely related to the active textbook.',
        false_description:
          'Unrelated concept with no useful connection to the current question or textbook.',
      },
    };
    count += 1;
  }

  if (count > 0) {
    batches.push(current);
  }
  return batches;
}

export function buildPreAnswerQuestions(
  hasActiveTextbook: boolean,
  _steeringPreset: SteeringPreset = 'auto',
) {
  return {
    retrieval_mode: {
      type: 'choice' as const,
      instructions:
        'Should My State retrieval run in strict high-precision mode or creative cross-domain bridge mode?',
      criteria: {
        strict: 'Direct factual, focused technical lookup, or exact textbook study where irrelevant state items would distract.',
        creative: 'Strategic advice, cross-textbook transfer, open brainstorming, mindset, or comparison benefiting from broader mental-state links.',
      },
    },
    retrieval_capacity: {
      type: 'choice' as const,
      instructions: 'How much capacity of My State context should be allocated?',
      criteria: {
        c100: 'Narrow quick question requiring only the top few state items.',
        c300: 'Normal technical/personal dialogue needing balanced mental state.',
        c500: 'Broad synthesis, multi-chapter review, or major strategic decision.',
      },
    },
    thinking_level: {
      type: 'choice' as const,
      instructions:
        hasActiveTextbook
          ? 'What reasoning depth does the main LLM need for combining the full Active Textbook with My State?'
          : 'What reasoning depth does the main LLM need for this turn?',
      criteria: {
        minimal: 'Trivial greeting, acknowledgement, or one-word lookup.',
        low: 'Simple direct question with clear answer.',
        medium: 'Standard technical explanation, comparison, or coaching turn.',
        high: 'Deep root-cause diagnosis, multi-rail hardware trace, complex trade-off, or cross-textbook synthesis.',
      },
    },
    response_style: {
      type: 'choice' as const,
      instructions:
        'Which presentation style best serves this request? Honor any user style preferences from My State.',
      criteria: {
        concise: 'Short direct answer without fluff.',
        balanced: 'Clear structured explanation with practical depth.',
        structured: 'Step-by-step diagnostic breakdown, bulleted framework, or dense study guide.',
      },
    },
    response_stance: {
      type: 'choice' as const,
      instructions:
        'What conversational stance should the assistant take? Honor any user preferences from My State.',
      criteria: {
        direct_answer: 'Answer directly right away.',
        clarify_first: 'Brief answer plus one crisp clarifying check on an ambiguous detail.',
        proactive_partner: 'Spot blind spots, connect past gaps, and suggest the next high-leverage step.',
      },
    },
    advisory_rigor: {
      type: 'choice' as const,
      instructions:
        'How rigorous/critical should the assistant be? Honor any user feedback or preferences from My State.',
      criteria: {
        supportive: 'Encouraging, patient step-by-step clarity.',
        objective_mentor: 'Honest, calm, balanced technical mentor.',
        strict_critic: 'Uncompromising engineer/critic exposing weak assumptions and gaps directly.',
      },
    },
    full_profile_needed: {
      type: 'noul' as const,
      instructions:
        'Does the user ask a broad question about themselves overall (who they are, all their preferences/goals, full profile summary)?',
      criteria: {
        true_description: 'Yes, asks broadly about overall profile, tastes, strengths/weaknesses across areas.',
        false_description: 'No, focused on a specific topic or textbook section.',
      },
    },
    textbook_bridge_needed: {
      type: 'noul' as const,
      instructions:
        'Does this turn benefit from bridging past learning gaps/strengths from My State onto the active Textbook?',
      criteria: {
        true_description: 'Yes, active study/debugging/comparison where prior mental state matters.',
        false_description: 'No, purely standalone question unrelated to prior cognitive state.',
      },
    },
    web_search_needed: {
      type: 'noul' as const,
      instructions:
        'Should the assistant run a live web search (Tavily) before answering? Return true when the question depends on recent events, current prices/releases/specs/documentation, external facts not inside the active textbook, or explicit verification from the web.',
      criteria: {
        true_description:
          'Yes — asks about current/latest info, news, prices, newer hardware/software specs, third-party datasheets, or external facts to verify online.',
        false_description:
          'No — casual greeting, pure reasoning/math, personal reflection, or fully answered by the active textbook and stable general knowledge.',
      },
    },
  };
}

export const WEB_SEARCH_THRESHOLD = 0.55;

export function resolvePreAnswerDecisionPlan(
  rawAnswers: Record<string, RawDecisionChoiceAnswer | RawDecisionNoulAnswer | undefined>,
  steeringPreset: SteeringPreset,
  latencyMs: number,
): PreAnswerDecisionPlan {
  const getChoice = <T extends string | number>(
    key: string,
    fallback: T,
    mapFn?: (raw: string) => T,
  ) => {
    const ans = rawAnswers[key] as RawDecisionChoiceAnswer | undefined;
    const rawVal = ans?.choice;
    const mapped = rawVal ? (mapFn ? mapFn(rawVal) : (rawVal as T)) : fallback;
    return {
      value: mapped,
      confidence: typeof ans?.confidence === 'number' ? ans.confidence : 0.75,
      probabilities: ans?.probabilities ?? {},
    };
  };

  const fullProfile = (rawAnswers.full_profile_needed as RawDecisionNoulAnswer | undefined)?.noul ?? 0;
  const bridgeScore = (rawAnswers.textbook_bridge_needed as RawDecisionNoulAnswer | undefined)?.noul ?? 0;
  const webSearchScore = (rawAnswers.web_search_needed as RawDecisionNoulAnswer | undefined)?.noul ?? 0;

  let mode = getChoice<RetrievalMode>('retrieval_mode', 'strict');
  let rigor = getChoice<AdvisoryRigor>('advisory_rigor', 'objective_mentor');
  let style = getChoice<ResponseStyle>('response_style', 'balanced');

  if (steeringPreset === 'strict_critic') {
    rigor = { ...rigor, value: 'strict_critic' };
  } else if (steeringPreset === 'supportive') {
    rigor = { ...rigor, value: 'supportive' };
  } else if (steeringPreset === 'concise_executive') {
    style = { ...style, value: 'concise' };
  } else if (steeringPreset === 'workshop_study') {
    mode = { ...mode, value: 'creative' };
    style = { ...style, value: 'structured' };
  }

  return {
    retrieval_mode: mode,
    retrieval_capacity: getChoice<RetrievalCapacity>('retrieval_capacity', 300, (v) =>
      v === 'c100' ? 100 : v === 'c500' ? 500 : 300,
    ),
    thinking_level: getChoice<ThinkingLevel>('thinking_level', 'medium'),
    response_style: style,
    response_stance: getChoice<ResponseStance>('response_stance', 'direct_answer'),
    advisory_rigor: rigor,
    full_profile_score: Number(fullProfile.toFixed(3)),
    full_profile_triggered: fullProfile >= FULL_PROFILE_THRESHOLD,
    textbook_bridge_score: Number(bridgeScore.toFixed(3)),
    web_search_score: Number(webSearchScore.toFixed(3)),
    web_search_triggered: webSearchScore >= WEB_SEARCH_THRESHOLD,
    steering_preset_applied: steeringPreset,
    decision_latency_ms: Math.max(0, Math.round(latencyMs)),
  };
}

/**
 * Ranks and filters My State candidates by fusing:
 * 1) Calibrated probability from `gemini-decision-2`
 * 2) Hierarchical path proximity + sibling textbook bridge score
 */
export function rankAndFilterStateItems(
  items: StateItem[],
  decisionAnswers: Record<string, RawDecisionNoulAnswer | undefined>,
  mode: RetrievalMode,
  capacity: RetrievalCapacity,
  activeTextbook: Textbook | null,
  fullProfileTriggered: boolean,
): RetrievedStateMatch[] {
  const threshold = mode === 'strict' ? STRICT_THRESHOLD : CREATIVE_THRESHOLD;
  const maxItems = fullProfileTriggered ? 20 : capacity === 100 ? 6 : capacity === 300 ? 12 : 18;

  const scored: RetrievedStateMatch[] = items.map((item) => {
    const rawDecision = decisionAnswers[`st_${item.id}`]?.noul;
    const decisionScore =
      typeof rawDecision === 'number' && Number.isFinite(rawDecision)
        ? Math.max(0, Math.min(1, rawDecision))
        : 0;

    const { proximity, reason } = evaluateTextbookBridge(
      item,
      activeTextbook?.subject_path ?? null,
      activeTextbook?.domain_tags ?? [],
    );

    // Fuse calibrated semantic decision probability with structural ontology bridge
    const combinedScore = Number(
      Math.min(1, decisionScore * 0.72 + proximity * 0.28 + (item.stance === 'gap' && proximity >= 0.6 ? 0.08 : 0)).toFixed(3),
    );

    return {
      id: item.id,
      text: item.text,
      scope: item.scope,
      stance: item.stance,
      subject_paths: item.subject_paths,
      tags: item.tags,
      decision_score: Number(decisionScore.toFixed(3)),
      path_proximity: proximity,
      combined_score: combinedScore,
      bridge_reason: reason,
      ...(item.textbook_ref ? { textbook_ref: item.textbook_ref } : {}),
    };
  });

  if (fullProfileTriggered) {
    return scored
      .sort((a, b) => b.combined_score - a.combined_score || a.id - b.id)
      .slice(0, maxItems);
  }

  return scored
    .filter((entry) => entry.decision_score >= threshold || (entry.path_proximity >= 0.78 && entry.decision_score >= 0.35))
    .sort((a, b) => b.combined_score - a.combined_score || b.decision_score - a.decision_score)
    .slice(0, maxItems);
}

/**
 * Ranks and filters permanent Question List items by fusing Decision 2 probabilities
 * with hierarchical path proximity + due/lapse urgency across all textbooks.
 */
export function rankAndFilterQuestions(
  questions: QuestionItem[],
  decisionAnswers: Record<string, RawDecisionNoulAnswer | undefined>,
  mode: RetrievalMode,
  activeTextbook: Textbook | null,
  now: Date = new Date(),
): RetrievedQuestionMatch[] {
  const threshold = mode === 'strict' ? STRICT_THRESHOLD - 0.08 : CREATIVE_THRESHOLD;

  const scored: RetrievedQuestionMatch[] = questions.map((q) => {
    const rawDecision = decisionAnswers[`ql_${q.id}`]?.noul;
    const decisionScore =
      typeof rawDecision === 'number' && Number.isFinite(rawDecision)
        ? Math.max(0, Math.min(1, rawDecision))
        : 0;
    const due = isQuestionDue(q, now);

    const { proximity, reason } = evaluateTextbookBridge(
      { subject_paths: q.subject_paths, tags: q.tags, stance: q.lapses > 0 ? 'gap' : 'understood' },
      activeTextbook?.subject_path ?? null,
      activeTextbook?.domain_tags ?? [],
    );

    const urgencyBoost = (due ? 0.05 : 0) + (q.lapses > 0 ? Math.min(0.08, q.lapses * 0.04) : 0);
    const combinedScore = Number(
      Math.min(1, decisionScore * 0.7 + proximity * 0.25 + urgencyBoost).toFixed(3),
    );

    return {
      id: q.id,
      prompt: q.prompt,
      subject_paths: q.subject_paths,
      tags: q.tags,
      repetitions: q.repetitions,
      lapses: q.lapses,
      due,
      decision_score: Number(decisionScore.toFixed(3)),
      path_proximity: proximity,
      combined_score: combinedScore,
      bridge_reason: reason,
    };
  });

  return scored
    .filter((entry) => entry.decision_score >= threshold || (entry.path_proximity >= 0.78 && entry.decision_score >= 0.35))
    .sort((a, b) => b.combined_score - a.combined_score || b.decision_score - a.decision_score)
    .slice(0, 6);
}

/**
 * Validates and sanitizes reinterpretation operations produced by the LLM.
 * Enforces Zero-Contamination rules: rejects pure textbook facts and strips illegal `personal` tags.
 */
export function validateReinterpretationOperations(
  rawOps: unknown,
  existingItems: StateItem[],
  activeTextbook: Textbook | null,
): {
  valid: Array<{
    op: 'add' | 'replace' | 'remove';
    id?: number;
    text?: string;
    scope?: StateScope;
    stance?: StateStance;
    source_type?: StateSourceType;
    subject_paths?: string[];
    tags?: string[];
    textbook_ref?: { textbook_id: string; textbook_title: string; section_hint?: string };
  }>;
  rejected: Array<{ text: string; reason: string }>;
} {
  if (!Array.isArray(rawOps)) {
    return { valid: [], rejected: [] };
  }

  const existingIds = new Set(existingItems.map((i) => i.id));
  const valid: Array<{
    op: 'add' | 'replace' | 'remove';
    id?: number;
    text?: string;
    scope?: StateScope;
    stance?: StateStance;
    source_type?: StateSourceType;
    subject_paths?: string[];
    tags?: string[];
    textbook_ref?: { textbook_id: string; textbook_title: string; section_hint?: string };
  }> = [];
  const rejected: Array<{ text: string; reason: string }> = [];

  for (const raw of rawOps) {
    if (!raw || typeof raw !== 'object') continue;
    const opObj = raw as ReinterpretationOperation;
    if (opObj.op === 'remove') {
      if (typeof opObj.id === 'number' && existingIds.has(opObj.id)) {
        valid.push({ op: 'remove', id: opObj.id });
      }
      continue;
    }

    if (opObj.op !== 'add' && opObj.op !== 'replace') continue;
    if (opObj.op === 'replace' && (typeof opObj.id !== 'number' || !existingIds.has(opObj.id))) {
      continue;
    }

    const text = typeof opObj.text === 'string' ? opObj.text.trim().slice(0, 600) : '';
    if (!text) continue;

    let scope: StateScope = STATE_SCOPES.includes(opObj.scope as StateScope)
      ? (opObj.scope as StateScope)
      : activeTextbook
      ? 'cognitive'
      : 'personal';

    const stance: StateStance = STATE_STANCES.includes(opObj.stance as StateStance)
      ? (opObj.stance as StateStance)
      : 'fact';

    const sourceType: StateSourceType = STATE_SOURCE_TYPES.includes(opObj.source_type as StateSourceType)
      ? (opObj.source_type as StateSourceType)
      : activeTextbook
      ? 'textbook_reaction'
      : 'reinterpreted';

    const rawTags = Array.isArray(opObj.tags)
      ? opObj.tags.filter((t): t is string => typeof t === 'string')
      : [];

    const contam = auditScopeContamination({
      text,
      scope,
      source_type: sourceType,
      tags: rawTags,
      is_pure_textbook_fact: Boolean(opObj.is_pure_textbook_fact),
    });

    if (!contam.ok) {
      if (opObj.is_pure_textbook_fact) {
        rejected.push({ text, reason: contam.reason ?? 'Pure textbook fact rejected.' });
        continue;
      }
      // Auto-remediate scope downgrade rather than contaminating `personal`
      scope = contam.suggestedScope ?? 'domain';
    }

    const tags = normalizeTagList(rawTags, { forbidPersonalTag: scope !== 'personal' });
    const rawPaths = Array.isArray(opObj.subject_paths)
      ? opObj.subject_paths.filter((p): p is string => typeof p === 'string')
      : [];
    const subjectPaths = normalizeSubjectPaths(
      rawPaths.length > 0
        ? rawPaths
        : activeTextbook?.subject_path
        ? [activeTextbook.subject_path]
        : [],
    );

    valid.push({
      op: opObj.op,
      ...(opObj.op === 'replace' ? { id: opObj.id } : {}),
      text,
      scope,
      stance,
      source_type: sourceType,
      subject_paths: subjectPaths,
      tags,
      ...(activeTextbook && sourceType === 'textbook_reaction'
        ? {
            textbook_ref: {
              textbook_id: activeTextbook.id,
              textbook_title: activeTextbook.title,
              ...(typeof opObj.section_hint === 'string' && opObj.section_hint.trim()
                ? { section_hint: opObj.section_hint.trim().slice(0, 120) }
                : {}),
            },
          }
        : {}),
    });
  }

  return { valid, rejected };
}

/** Formats the immutable system prompt that wires all 3 Pillars cleanly into Gemini Helium. */
export function buildTriStateSystemInstruction(params: {
  activeModelLabel: AssistantModelLabel;
  activeTextbook: Textbook | null;
  retrievedState: RetrievedStateMatch[];
  matchingQuestions?: Array<{ id: number; prompt: string; lapses: number; repetitions: number; due: boolean }>;
  plan: PreAnswerDecisionPlan;
  operatingRules: string;
  targetLanguage: 'Persian' | 'English';
  webSearchContext?: string;
}): string {
  const {
    activeModelLabel,
    activeTextbook,
    retrievedState,
    matchingQuestions = [],
    plan,
    operatingRules,
    targetLanguage,
    webSearchContext = '',
  } = params;

  const textbookBlock = activeTextbook
    ? `## PILLAR 2 — ACTIVE TEXTBOOK (FULL VERBATIM, UNFILTERED)
Title: ${activeTextbook.title}
Subject Path: ${activeTextbook.subject_path}
Domain Tags: ${activeTextbook.domain_tags.join(', ') || 'none'}
IMPORTANT: Every word below is authoritative active source material. Do NOT invent textbook facts that contradict it. Do NOT treat textbook content as personal identity.
---
${activeTextbook.content}
---`
    : `## PILLAR 2 — ACTIVE TEXTBOOK
None active. This is an open conversation using only LLM State and My State.`;

  const stateBlock =
    retrievedState.length > 0
      ? retrievedState
          .map(
            (s) =>
              `- [#${s.id} | scope:${s.scope} | stance:${s.stance} | paths:${s.subject_paths.join(', ') || 'none'} | tags:${s.tags.join(', ') || 'none'} | decision:${s.decision_score.toFixed(2)} | bridge:${s.bridge_reason}]\n  ${s.text}`,
          )
          .join('\n')
      : '(No My State items passed the Decision 2 relevance gate for this turn.)';

  const questionsBlock =
    matchingQuestions.length > 0
      ? `\n## QUESTION LIST — ACTIVE SPACED-REPETITION CONTEXT
The user tracks these concept questions on this topic (lapses indicate active weak spots):
${matchingQuestions
  .map((q) => `- [Q#${q.id} | ${q.due ? 'DUE' : 'scheduled'} | reps:${q.repetitions} | lapses:${q.lapses}] ${q.prompt}`)
  .join('\n')}\n`
      : '';

  return `You are Mnemos Atelier, a sharp, pragmatic personal learning assistant uniting three distinct pillars plus a spaced-repetition Question List:

## PILLAR 1 — LLM STATE (READ-ONLY)
Active Model: ${activeModelLabel}. Use your pre-trained knowledge honestly; if unsure, state clearly what you do not know. Never claim your underlying model state was modified.

${textbookBlock}

## PILLAR 3 — MY STATE (DECISION-2 CALIBRATED SUBSET)
These represent the user's own mental position, blind spots, strengths, preferences, dislikes, and project goals — filtered specifically for this turn and active textbook:
${stateBlock}
${questionsBlock}${webSearchContext ? `\n## LIVE WEB SEARCH RESULTS (TAVILY)\nUse these up-to-date external sources when relevant and cite exact URLs cleanly if referencing specific external facts:\n${webSearchContext}\n` : ''}
## RESPONSE CONFIGURATION
- Reply Language: ${targetLanguage} (match natural idiomatic ${targetLanguage}; keep exact technical terms/model numbers in English when clearer).
- Presentation Style: ${plan.response_style.value}
- Conversational Stance: ${plan.response_stance.value}
- Advisory Rigor: ${plan.advisory_rigor.value}
${operatingRules ? `\n## USER OPERATING RULES\n${operatingRules}\n` : ''}
## CORE RULES
1. Never confuse Active Textbook facts with the user's personal identity.
2. Honor any \`preference\` or \`meta\` entries in My State (e.g., preferred explanation format, tone, brevity, or step-by-step trees) over generic defaults so feedback directly shapes future replies.
3. When My State shows a prior \`gap\`, \`partial\`, or \`deferred\` item on a sibling topic (e.g., iPhone 18 PM vs iPhone 17 PM), explicitly bridge it to the active Textbook to help close the blind spot.
4. Reinforce struggling or due Question List items naturally when relevant to the user's question without spoiling flashcards unnecessarily.
5. Keep explanations crisp, deeply grounded, and free of filler or flattery.
6. Do NOT mention internal JSON or pretend to run reinterpretation automatically on this turn — reinterpretation runs explicitly when the user ends or reviews the session.
7. Conversational Question Extraction (ONLY when explicitly requested): If and ONLY if the user explicitly asks you to extract, create, or save questions/flashcards (for example: "make 4 questions from this section", "از این بخش سوال در بیار", "اینو تبدیل به سوال کن"), write ONLY a brief 1-line conversational intro (e.g., "این سوال را از این بخش درآوردم:" or "Here are 3 questions:") and DO NOT repeat, list, or write out the question(s) or answer(s) in your prose text. Put all extracted question(s) (whether 1 or several) ONLY inside one fenced code block at the very end using this exact tag:
\`\`\`mnemos_questions
[{"prompt":"clear question","answer":"concise accurate answer","tags":["domain-tag"],"section_hint":"optional section name"}]
\`\`\`
The app strips the raw block and renders each extracted question directly as a single clean card with a confirmation checkmark so nothing is duplicated and nothing is added to Question List until the user checks it. Never attach the literal tag \`personal\`. When the user does NOT ask to extract/save questions, NEVER output a \`mnemos_questions\` block.`;
}

export interface ExtractedQuestionDraft {
  prompt: string;
  answer: string;
  hint?: string;
  tags: string[];
  section_hint?: string;
}

const QUESTION_BLOCK_COMPLETE_RE = /```mnemos_questions\s*([\s\S]*?)```/gi;
const QUESTION_BLOCK_PARTIAL_RE = /```mnemos_questions[\s\S]*$/i;

/** Removes complete or still-streaming `mnemos_questions` blocks so raw JSON never flickers in chat UI. */
export function stripStreamingQuestionBlock(text: string): string {
  return text
    .replace(QUESTION_BLOCK_COMPLETE_RE, '')
    .replace(QUESTION_BLOCK_PARTIAL_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Extracts validated question drafts from an assistant reply's `mnemos_questions` JSON block. */
export function parseConversationalQuestions(rawText: string): {
  cleanText: string;
  questions: ExtractedQuestionDraft[];
} {
  const questions: ExtractedQuestionDraft[] = [];
  const matches = Array.from(rawText.matchAll(QUESTION_BLOCK_COMPLETE_RE));

  for (const match of matches) {
    const jsonPayload = (match[1] ?? '').trim();
    if (!jsonPayload) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonPayload);
    } catch {
      continue;
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { questions?: unknown }).questions)
        ? (parsed as { questions: unknown[] }).questions
        : [];

    for (const entry of list) {
      if (questions.length >= 20) break;
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim().slice(0, 600) : '';
      const answer = typeof rec.answer === 'string' ? rec.answer.trim().slice(0, 2000) : '';
      if (!prompt || !answer) continue;
      const hint =
        typeof rec.hint === 'string' && rec.hint.trim()
          ? rec.hint.trim().slice(0, 240)
          : undefined;
      const section_hint =
        typeof rec.section_hint === 'string' && rec.section_hint.trim()
          ? rec.section_hint.trim().slice(0, 120)
          : undefined;
      const tags = Array.isArray(rec.tags)
        ? rec.tags
            .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
            .map((t) => t.trim())
            .slice(0, 8)
        : [];
      questions.push({
        prompt,
        answer,
        ...(hint ? { hint } : {}),
        tags,
        ...(section_hint ? { section_hint } : {}),
      });
    }
  }

  return {
    cleanText: stripStreamingQuestionBlock(rawText),
    questions,
  };
}

const RTL_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_CHAR_RE = /[A-Za-z]/g;

/**
 * Determines the dominant reading direction ('rtl' or 'ltr') of a message
 * based on the majority script in prose (ignoring code blocks, inline code, and URLs).
 */
export function detectTextDirection(text: string): 'rtl' | 'ltr' {
  const prose = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ');
  const rtlCount = prose.match(RTL_CHAR_RE)?.length ?? 0;
  const latinCount = prose.match(LATIN_CHAR_RE)?.length ?? 0;
  if (rtlCount === 0) return 'ltr';
  return rtlCount >= latinCount ? 'rtl' : 'ltr';
}

