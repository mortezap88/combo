import { GoogleGenAI } from '@google/genai';
import {
  callFarsiRouterChat,
  callFarsiRouterChatStream,
} from './farsirouter.ts';
import {
  buildTavilyQuery,
  formatTavilyContext,
  searchTavily,
} from './tavily.ts';
import {
  buildDecisionInput,
  buildPreAnswerQuestions,
  buildQuestionDecisionQuestionBatches,
  buildStateDecisionQuestionBatches,
  buildTriStateSystemInstruction,
  detectReplyLanguage,
  getModelDisplayLabel,
  normalizeChatModelId,
  rankAndFilterQuestions,
  rankAndFilterStateItems,
  resolvePreAnswerDecisionPlan,
  validateReinterpretationOperations,
  type RawDecisionChoiceAnswer,
  type RawDecisionNoulAnswer,
} from '../shared/learnerLogic.ts';
import type {
  AssistantModelLabel,
  ChatMessage,
  ChatModelId,
  PreAnswerDecisionPlan,
  QuestionItem,
  RetrievedQuestionMatch,
  RetrievedStateMatch,
  SessionProposedQuestion,
  StateItem,
  SteeringPreset,
  Textbook,
  ThinkingLevel,
  TraceStage,
  TraceTokenUsage,
} from '../shared/types.ts';
import { countWords } from '../shared/tagging.ts';

function requireApiKey(): string {
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return key;
}

let _ai: GoogleGenAI | null = null;
let _decisionsAi: GoogleGenAI | null = null;

/** Primary Interactions API client (Gemini Helium / Flash-Lite). */
export function getAiClient(): GoogleGenAI {
  if (!_ai) {
    _ai = new GoogleGenAI({
      apiKey: requireApiKey(),
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return _ai;
}

/** Decisions API client — mandatory apiVersion: "v1beta" for gemini-decision-2. */
export function getDecisionsAiClient(): GoogleGenAI {
  if (!_decisionsAi) {
    _decisionsAi = new GoogleGenAI({
      apiKey: requireApiKey(),
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return _decisionsAi;
}

function extractThoughtSummary(steps: unknown): string {
  if (!Array.isArray(steps)) return '';
  const parts: string[] = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const typed = step as { type?: string; summary?: unknown };
    if (typed.type === 'thought' && Array.isArray(typed.summary)) {
      const chunk = typed.summary
        .filter(
          (c): c is { type: string; text: string } =>
            Boolean(
              c &&
                typeof c === 'object' &&
                (c as { type?: string }).type === 'text' &&
                typeof (c as { text?: unknown }).text === 'string',
            ),
        )
        .map((c) => c.text)
        .join('');
      if (chunk.trim()) parts.push(chunk.trim());
    }
  }
  return parts.join('\n\n').slice(0, 6000);
}

function extractTokenUsage(usage: unknown): TraceTokenUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const u = usage as Record<string, unknown>;
  const out: TraceTokenUsage = {};
  if (typeof u.total_input_tokens === 'number') out.input_tokens = u.total_input_tokens;
  if (typeof u.total_output_tokens === 'number') out.output_tokens = u.total_output_tokens;
  if (typeof u.total_thought_tokens === 'number') out.thought_tokens = u.total_thought_tokens;
  if (typeof u.total_tokens === 'number') out.total_tokens = u.total_tokens;
  if (typeof u.total_cached_tokens === 'number') out.cached_tokens = u.total_cached_tokens;
  if (typeof u.total_tool_use_tokens === 'number') out.tool_use_tokens = u.total_tool_use_tokens;
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractWebSearchTrace(steps: unknown, usage: unknown): {
  usedWebSearch: boolean;
  queries: string[];
} {
  const queries: string[] = [];
  let usedWebSearch = false;
  if (Array.isArray(steps)) {
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue;
      const typed = step as { type?: string; arguments?: { queries?: unknown } };
      if (typed.type === 'google_search_call' || typed.type === 'google_search_result') {
        usedWebSearch = true;
        if (Array.isArray(typed.arguments?.queries)) {
          for (const q of typed.arguments.queries) {
            if (typeof q === 'string' && q.trim()) queries.push(q.trim());
          }
        }
      }
    }
  }
  if (usage && typeof usage === 'object') {
    const grounding = (usage as { grounding_tool_count?: unknown }).grounding_tool_count;
    if (Array.isArray(grounding)) {
      for (const entry of grounding) {
        if (
          entry &&
          typeof entry === 'object' &&
          (entry as { type?: string }).type === 'google_search' &&
          typeof (entry as { count?: number }).count === 'number' &&
          (entry as { count: number }).count > 0
        ) {
          usedWebSearch = true;
        }
      }
    }
  }
  return { usedWebSearch, queries: Array.from(new Set(queries)) };
}

function buildTraceStages(params: {
  imageCount: number;
  decisionLatencyMs: number;
  generationLatencyMs: number;
  plan: PreAnswerDecisionPlan;
  totalStateCount: number;
  retrievedStateCount: number;
  totalQuestionCount: number;
  retrievedQuestionCount: number;
  activeTextbook: Textbook | null;
  usedWebSearch: boolean;
  webSearchQueries: string[];
  webSearchDetail?: string;
  webSearchLatencyMs?: number;
  modelLabel: AssistantModelLabel;
  thinkingLevel: ThinkingLevel;
  tokenUsage?: TraceTokenUsage;
}): TraceStage[] {
  const tbWords = params.activeTextbook ? countWords(params.activeTextbook.content) : 0;
  return [
    {
      name: 'Input Check',
      status: 'completed',
      detail:
        params.imageCount > 0
          ? `Text + ${params.imageCount} attached image${params.imageCount === 1 ? '' : 's'}`
          : 'Text message (no images attached)',
    },
    {
      name: 'Decision 2 Routing',
      status: 'completed',
      latency_ms: params.decisionLatencyMs,
      detail: `mode=${params.plan.retrieval_mode.value}, cap=${params.plan.retrieval_capacity.value}, thinking=${params.thinkingLevel}, stance=${params.plan.response_stance.value}, style=${params.plan.response_style.value}, rigor=${params.plan.advisory_rigor.value}`,
    },
    {
      name: 'My State Retrieval',
      status: params.retrievedStateCount > 0 ? 'completed' : 'empty',
      detail: `${params.retrievedStateCount} matched out of ${params.totalStateCount}${params.plan.full_profile_triggered ? ' (full profile triggered)' : ''}`,
    },
    {
      name: 'Question Bank Retrieval',
      status:
        params.totalQuestionCount === 0
          ? 'skipped'
          : params.retrievedQuestionCount > 0
            ? 'completed'
            : 'empty',
      detail:
        params.totalQuestionCount === 0
          ? 'No questions saved yet'
          : `${params.retrievedQuestionCount} matched out of ${params.totalQuestionCount}`,
    },
    {
      name: 'Active Textbook Feed',
      status: params.activeTextbook ? 'completed' : 'skipped',
      detail: params.activeTextbook
        ? `Fed verbatim: ${tbWords} words (${params.activeTextbook.title})`
        : 'No textbook selected for this chat',
    },
    {
      name: 'Web Search',
      status: params.usedWebSearch ? 'completed' : 'skipped',
      ...(typeof params.webSearchLatencyMs === 'number'
        ? { latency_ms: params.webSearchLatencyMs }
        : {}),
      detail:
        params.webSearchDetail ??
        (params.usedWebSearch
          ? `Used via Tavily (${params.webSearchQueries.join(', ')})`
          : `Skipped (Decision 2 score ${(params.plan.web_search_score ?? 0).toFixed(2)})`),
    },
    {
      name: 'Model Generation',
      status: 'completed',
      latency_ms: params.generationLatencyMs,
      detail: `${params.modelLabel} · thinking=${params.thinkingLevel}${
        typeof params.tokenUsage?.thought_tokens === 'number'
          ? ` · ${params.tokenUsage.thought_tokens} thought tok`
          : ''
      }${
        typeof params.tokenUsage?.total_tokens === 'number'
          ? ` · ${params.tokenUsage.total_tokens} total tok`
          : ''
      }`,
    },
  ];
}

/** Runs Decision 2 (`gemini-decision-2`) to plan the turn AND score BOTH My State and permanent Question List candidates. */
export async function runDecisionPipeline(params: {
  stateItems: StateItem[];
  questions: QuestionItem[];
  activeChat: ChatMessage[];
  activeTextbook: Textbook | null;
  steeringPreset: SteeringPreset;
}): Promise<{
  retrievedState: RetrievedStateMatch[];
  retrievedQuestions: RetrievedQuestionMatch[];
  plan: PreAnswerDecisionPlan;
  latencyMs: number;
}> {
  const { stateItems, questions, activeChat, activeTextbook } = params;
  const decisionsAi = getDecisionsAiClient();
  const preferenceItems = stateItems.filter((i) => i.scope === 'preference' || i.scope === 'meta');
  const input = buildDecisionInput(activeChat, activeTextbook, preferenceItems);
  const start = Date.now();

  const planQuestions = buildPreAnswerQuestions(Boolean(activeTextbook), 'auto');
  const stateBatches = buildStateDecisionQuestionBatches(stateItems, activeTextbook);
  const questionBatches = buildQuestionDecisionQuestionBatches(questions, activeTextbook);

  // Run plan evaluation, My State batches, and permanent Question List batches in parallel
  const [planResult, ...batchResults] = await Promise.all([
    decisionsAi.decisions.create({
      model: 'gemini-decision-2',
      input,
      questions: planQuestions,
    }),
    ...stateBatches.map((q) =>
      decisionsAi.decisions.create({
        model: 'gemini-decision-2',
        input,
        questions: q,
      }),
    ),
    ...questionBatches.map((q) =>
      decisionsAi.decisions.create({
        model: 'gemini-decision-2',
        input,
        questions: q,
      }),
    ),
  ]);

  const latencyMs = Date.now() - start;

  const planAnswers = (planResult.answers ?? {}) as Record<
    string,
    RawDecisionChoiceAnswer | RawDecisionNoulAnswer | undefined
  >;
  const plan = resolvePreAnswerDecisionPlan(planAnswers, 'auto', latencyMs);

  const stateBatchResults = batchResults.slice(0, stateBatches.length);
  const questionBatchResults = batchResults.slice(stateBatches.length);

  const mergedStateAnswers: Record<string, RawDecisionNoulAnswer | undefined> = {};
  for (const res of stateBatchResults) {
    const answers = (res.answers ?? {}) as Record<string, RawDecisionNoulAnswer | undefined>;
    Object.assign(mergedStateAnswers, answers);
  }

  const mergedQuestionAnswers: Record<string, RawDecisionNoulAnswer | undefined> = {};
  for (const res of questionBatchResults) {
    const answers = (res.answers ?? {}) as Record<string, RawDecisionNoulAnswer | undefined>;
    Object.assign(mergedQuestionAnswers, answers);
  }

  const retrievedState = rankAndFilterStateItems(
    stateItems,
    mergedStateAnswers,
    plan.retrieval_mode.value,
    plan.retrieval_capacity.value,
    activeTextbook,
    plan.full_profile_triggered,
  );

  const retrievedQuestions = rankAndFilterQuestions(
    questions,
    mergedQuestionAnswers,
    plan.retrieval_mode.value,
    activeTextbook,
  );

  return { retrievedState, retrievedQuestions, plan, latencyMs };
}

/** Generates the main Assistant reply via Gemini Helium (or Flash-Lite) using immutable LLM State + verbatim Textbook + Decision-2-filtered My State & Question List. */
export async function generateAssistantReply(params: {
  activeChat: ChatMessage[];
  activeTextbook: Textbook | null;
  stateItems: StateItem[];
  questions: QuestionItem[];
  selectedModel: ChatModelId;
  steeringPreset: SteeringPreset;
  operatingRules: string;
}): Promise<{
  replyText: string;
  modelUsed: AssistantModelLabel;
  thinkingSummary: string;
  thinkingLevel: ThinkingLevel;
  tokenUsage?: TraceTokenUsage;
  usedWebSearch: boolean;
  webSearchQueries: string[];
  hasImages: boolean;
  imageCount: number;
  generationLatencyMs: number;
  stages: TraceStage[];
  retrievedState: RetrievedStateMatch[];
  retrievedQuestions: RetrievedQuestionMatch[];
  plan: PreAnswerDecisionPlan;
  decisionLatencyMs: number;
}> {
  const modelId = normalizeChatModelId(params.selectedModel);
  const modelLabel = getModelDisplayLabel(modelId);
  const operatingRules = '';

  const {
    retrievedState,
    retrievedQuestions,
    plan,
    latencyMs: decisionLatencyMs,
  } = await runDecisionPipeline({
    stateItems: params.stateItems,
    questions: params.questions,
    activeChat: params.activeChat,
    activeTextbook: params.activeTextbook,
    steeringPreset: 'auto',
  });

  const matchingQuestions = retrievedQuestions.map((q) => ({
    id: q.id,
    prompt: q.prompt,
    lapses: q.lapses,
    repetitions: q.repetitions,
    due: q.due,
  }));

  let usedWebSearch = false;
  let webSearchQueries: string[] = [];
  let webSearchContext = '';
  let webSearchDetail: string | undefined;
  let webSearchLatencyMs: number | undefined;
  if (plan.web_search_triggered) {
    const query = buildTavilyQuery(params.activeChat, params.activeTextbook);
    if (query) {
      const outcome = await searchTavily(query);
      if (outcome.ok) {
        usedWebSearch = true;
        webSearchQueries = [outcome.data.query];
        webSearchContext = formatTavilyContext(outcome.data);
        webSearchLatencyMs = outcome.data.latencyMs;
        webSearchDetail = `Used via Tavily (${outcome.data.results.length} results: ${outcome.data.query})`;
      } else {
        webSearchDetail = `Skipped (${outcome.reason})`;
      }
    }
  }

  const targetLanguage = detectReplyLanguage(params.activeChat);
  const systemInstruction = buildTriStateSystemInstruction({
    activeModelLabel: modelLabel,
    activeTextbook: params.activeTextbook,
    retrievedState,
    matchingQuestions,
    plan,
    operatingRules,
    targetLanguage,
    webSearchContext,
  });

  const latestUserMsg = [...params.activeChat].reverse().find((m) => m.role === 'user');
  const latestImages = latestUserMsg?.images ?? [];
  const thinkingLevel: ThinkingLevel = plan.thinking_level.value;
  const imageCount = latestImages.length;

  const fr = await callFarsiRouterChat({
    model: modelId,
    systemInstruction,
    activeChat: params.activeChat,
  });
  const stages = buildTraceStages({
    imageCount,
    decisionLatencyMs,
    generationLatencyMs: fr.generationLatencyMs,
    plan,
    totalStateCount: params.stateItems.length,
    retrievedStateCount: retrievedState.length,
    totalQuestionCount: params.questions.length,
    retrievedQuestionCount: retrievedQuestions.length,
    activeTextbook: params.activeTextbook,
    usedWebSearch,
    webSearchQueries,
    webSearchDetail,
    webSearchLatencyMs,
    modelLabel,
    thinkingLevel,
    tokenUsage: fr.tokenUsage,
  });
  return {
    replyText: fr.replyText,
    modelUsed: modelLabel,
    thinkingSummary: fr.thinkingSummary,
    thinkingLevel,
    tokenUsage: fr.tokenUsage,
    usedWebSearch,
    webSearchQueries,
    hasImages: imageCount > 0,
    imageCount,
    generationLatencyMs: fr.generationLatencyMs,
    stages,
    retrievedState,
    retrievedQuestions,
    plan,
    decisionLatencyMs,
  };
}

/** Streaming variant of generateAssistantReply using Interactions API SSE so proxies never time out. */
export async function generateAssistantReplyStream(
  params: {
    activeChat: ChatMessage[];
    activeTextbook: Textbook | null;
    stateItems: StateItem[];
    questions: QuestionItem[];
    selectedModel: ChatModelId;
    steeringPreset: SteeringPreset;
    operatingRules: string;
  },
  callbacks: {
    onDelta: (text: string) => void;
    onPlan?: (info: { modelUsed: AssistantModelLabel; decisionLatencyMs: number }) => void;
  },
): Promise<{
  replyText: string;
  modelUsed: AssistantModelLabel;
  thinkingSummary: string;
  thinkingLevel: ThinkingLevel;
  tokenUsage?: TraceTokenUsage;
  usedWebSearch: boolean;
  webSearchQueries: string[];
  hasImages: boolean;
  imageCount: number;
  generationLatencyMs: number;
  stages: TraceStage[];
  retrievedState: RetrievedStateMatch[];
  retrievedQuestions: RetrievedQuestionMatch[];
  plan: PreAnswerDecisionPlan;
  decisionLatencyMs: number;
}> {
  const modelId = normalizeChatModelId(params.selectedModel);
  const modelLabel = getModelDisplayLabel(modelId);
  const operatingRules = '';

  const {
    retrievedState,
    retrievedQuestions,
    plan,
    latencyMs: decisionLatencyMs,
  } = await runDecisionPipeline({
    stateItems: params.stateItems,
    questions: params.questions,
    activeChat: params.activeChat,
    activeTextbook: params.activeTextbook,
    steeringPreset: 'auto',
  });

  callbacks.onPlan?.({ modelUsed: modelLabel, decisionLatencyMs });

  const matchingQuestions = retrievedQuestions.map((q) => ({
    id: q.id,
    prompt: q.prompt,
    lapses: q.lapses,
    repetitions: q.repetitions,
    due: q.due,
  }));

  let usedWebSearch = false;
  let webSearchQueries: string[] = [];
  let webSearchContext = '';
  let webSearchDetail: string | undefined;
  let webSearchLatencyMs: number | undefined;
  if (plan.web_search_triggered) {
    const query = buildTavilyQuery(params.activeChat, params.activeTextbook);
    if (query) {
      const outcome = await searchTavily(query);
      if (outcome.ok) {
        usedWebSearch = true;
        webSearchQueries = [outcome.data.query];
        webSearchContext = formatTavilyContext(outcome.data);
        webSearchLatencyMs = outcome.data.latencyMs;
        webSearchDetail = `Used via Tavily (${outcome.data.results.length} results: ${outcome.data.query})`;
      } else {
        webSearchDetail = `Skipped (${outcome.reason})`;
      }
    }
  }

  const targetLanguage = detectReplyLanguage(params.activeChat);
  const systemInstruction = buildTriStateSystemInstruction({
    activeModelLabel: modelLabel,
    activeTextbook: params.activeTextbook,
    retrievedState,
    matchingQuestions,
    plan,
    operatingRules,
    targetLanguage,
    webSearchContext,
  });

  const latestUserMsg = [...params.activeChat].reverse().find((m) => m.role === 'user');
  const latestImages = latestUserMsg?.images ?? [];
  const thinkingLevel: ThinkingLevel = plan.thinking_level.value;
  const imageCount = latestImages.length;

  const fr = await callFarsiRouterChatStream(
    {
      model: modelId,
      systemInstruction,
      activeChat: params.activeChat,
    },
    { onDelta: callbacks.onDelta },
  );
  const stages = buildTraceStages({
    imageCount,
    decisionLatencyMs,
    generationLatencyMs: fr.generationLatencyMs,
    plan,
    totalStateCount: params.stateItems.length,
    retrievedStateCount: retrievedState.length,
    totalQuestionCount: params.questions.length,
    retrievedQuestionCount: retrievedQuestions.length,
    activeTextbook: params.activeTextbook,
    usedWebSearch,
    webSearchQueries,
    webSearchDetail,
    webSearchLatencyMs,
    modelLabel,
    thinkingLevel,
    tokenUsage: fr.tokenUsage,
  });
  return {
    replyText: fr.replyText,
    modelUsed: modelLabel,
    thinkingSummary: fr.thinkingSummary,
    thinkingLevel,
    tokenUsage: fr.tokenUsage,
    usedWebSearch,
    webSearchQueries,
    hasImages: imageCount > 0,
    imageCount,
    generationLatencyMs: fr.generationLatencyMs,
    stages,
    retrievedState,
    retrievedQuestions,
    plan,
    decisionLatencyMs,
  };
}

/**
 * Explicit Reinterpretation Session (runs ONLY when requested or when closing a chat, NOT per turn).
 * Analyzes Active Chat + optional Active Textbook reaction and produces strictly validated 6-axis operations.
 */
export async function runReinterpretation(params: {
  stateItems: StateItem[];
  activeChat: ChatMessage[];
  activeTextbook: Textbook | null;
}): Promise<{
  operations: ReturnType<typeof validateReinterpretationOperations>['valid'];
  rejected: ReturnType<typeof validateReinterpretationOperations>['rejected'];
  proposedQuestions: SessionProposedQuestion[];
}> {
  if (params.activeChat.length === 0) {
    return { operations: [], rejected: [], proposedQuestions: [] };
  }

  const ai = getAiClient();
  const existingSnapshot = params.stateItems
    .map(
      (i) =>
        `#${i.id} [scope:${i.scope} | stance:${i.stance} | paths:${i.subject_paths.join(', ')} | tags:${i.tags.join(', ')}]: ${i.text}`,
    )
    .join('\n');

  const chatTranscript = params.activeChat
    .map((m) => `${m.role.toUpperCase()}: ${m.text}`)
    .join('\n\n');

  const tbInfo = params.activeTextbook
    ? `Active Textbook: "${params.activeTextbook.title}" (path: ${params.activeTextbook.subject_path})`
    : 'Active Textbook: None (open conversation)';

  const prompt = `Analyze this completed conversation and return TWO things:
1) \`operations\`: ONLY meaningful updates to the user's long-term "My State".
2) \`proposed_questions\`: 0 to 5 crisp spaced-repetition question proposals drawn from concepts discussed or struggled with in the conversation (for the user to optionally tick into their Question Bank).

CRITICAL ZERO-CONTAMINATION RULES:
1. NEVER store pure textbook facts or general reference knowledge in My State. If an operation is pure textbook trivia, mark \`is_pure_textbook_fact: true\` so our validator rejects it.
2. NEVER assign \`scope: "personal"\` or tag \`"personal"\` to anything derived from studying a textbook! Technical confusions, mastery, gaps, strengths, and deferred items from a textbook MUST use \`scope: "cognitive"\` or \`"domain"\` and \`source_type: "textbook_reaction"\`.
3. Use hierarchical slash paths in \`subject_paths\` (lowercase kebab-case, e.g. \`electronics/iphone/18-pro-max/power-rail\`, \`business/repair-shop/pricing\`, \`profile/identity\`).
4. Use clean canonical lowercase kebab-case tags (no \`misc\`, \`general\`, \`user\`, \`note\`, \`textbook\`, and never \`personal\` on questions).
5. Prefer \`replace\` when updating an existing item's stance (e.g., turning a \`gap\` into \`partial\` or \`understood\`).
6. When the user gives feedback about how they want responses delivered (e.g., "I prefer this style", "keep answers shorter", "use step-by-step trees"), save it as \`scope: "preference"\` so Decision 2 automatically honors it in future turns.
7. Match the dominant language of the conversation (English or Persian) for \`proposed_questions\`.
8. If nothing durable changed or no study questions fit, return empty arrays.

${tbInfo}

EXISTING MY STATE:
${existingSnapshot || '(empty)'}

CONVERSATION TO INTERPRET:
${chatTranscript}`;

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    input: prompt,
    system_instruction:
      'You are a strict semantic memory interpreter enforcing a 6-axis taxonomy (scope, stance, source_type, subject_paths, tags, textbook_ref). Return ONLY valid JSON matching the schema.',
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          operations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['add', 'replace', 'remove'] },
                id: { type: 'integer' },
                text: { type: 'string' },
                scope: {
                  type: 'string',
                  enum: ['personal', 'cognitive', 'domain', 'preference', 'project', 'meta'],
                },
                stance: {
                  type: 'string',
                  enum: ['understood', 'partial', 'gap', 'strength', 'like', 'dislike', 'belief', 'fact', 'deferred'],
                },
                source_type: {
                  type: 'string',
                  enum: ['manual', 'chat_inferred', 'reinterpreted', 'textbook_reaction'],
                },
                subject_paths: { type: 'array', items: { type: 'string' } },
                tags: { type: 'array', items: { type: 'string' } },
                section_hint: { type: 'string' },
                is_pure_textbook_fact: { type: 'boolean' },
              },
              required: ['op'],
            },
          },
          proposed_questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                prompt: { type: 'string' },
                answer: { type: 'string' },
                hint: { type: 'string' },
                subject_paths: { type: 'array', items: { type: 'string' } },
                tags: { type: 'array', items: { type: 'string' } },
              },
              required: ['prompt', 'answer'],
            },
          },
        },
        required: ['operations', 'proposed_questions'],
      },
    },
    store: false,
  });

  const rawJson = interaction.output_text?.trim() || '{}';
  let parsed: unknown = {};
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    const match = rawJson.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
    if (match) parsed = JSON.parse(match[1]);
  }

  const rawOps = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { operations?: unknown }).operations)
      ? (parsed as { operations: unknown[] }).operations
      : [];

  const rawProposals =
    parsed && typeof parsed === 'object' && Array.isArray((parsed as { proposed_questions?: unknown }).proposed_questions)
      ? (parsed as { proposed_questions: unknown[] }).proposed_questions
      : [];

  const { valid, rejected } = validateReinterpretationOperations(
    rawOps,
    params.stateItems,
    params.activeTextbook,
  );

  const nowTs = Date.now();
  const proposedQuestions: SessionProposedQuestion[] = rawProposals
    .filter(
      (x): x is { prompt: string; answer: string; hint?: string; subject_paths?: string[]; tags?: string[] } =>
        Boolean(
          x &&
            typeof x === 'object' &&
            typeof (x as { prompt?: unknown }).prompt === 'string' &&
            (x as { prompt: string }).prompt.trim() &&
            typeof (x as { answer?: unknown }).answer === 'string' &&
            (x as { answer: string }).answer.trim(),
        ),
    )
    .slice(0, 5)
    .map((x, idx) => ({
      id: `prop_${nowTs}_${idx}`,
      prompt: x.prompt.trim().slice(0, 800),
      answer: x.answer.trim().slice(0, 2000),
      ...(typeof x.hint === 'string' && x.hint.trim() ? { hint: x.hint.trim().slice(0, 400) } : {}),
      subject_paths: Array.isArray(x.subject_paths)
        ? x.subject_paths.filter((p): p is string => typeof p === 'string')
        : params.activeTextbook
          ? [params.activeTextbook.subject_path]
          : [],
      tags: Array.isArray(x.tags)
        ? x.tags.filter((t): t is string => typeof t === 'string' && t.toLowerCase() !== 'personal')
        : [],
    }));

  return { operations: valid, rejected, proposedQuestions };
}

/** Extracts high-value spaced-repetition questions directly from an Active Textbook (or chat excerpt). */
export async function extractQuestionsFromSource(params: {
  sourceText: string;
  title: string;
  subjectPath: string;
  domainTags: string[];
  count: number;
}): Promise<Array<{ prompt: string; answer: string; hint?: string; section_hint?: string; tags: string[] }>> {
  const ai = getAiClient();
  const targetCount = Math.max(1, Math.min(8, params.count || 4));

  const prompt = `Extract ${targetCount} high-yield spaced-repetition flashcards (concept questions & crisp answers) from the following source material.

Source Title: ${params.title}
Subject Path: ${params.subjectPath}

RULES:
- Every question should test genuine understanding, fault diagnosis, sequencing, thresholds, or cause-and-effect — NOT trivial wording.
- Keep answers concise, accurate, and practical for active recall.
- NEVER include the tag "personal" or noise tags like "misc"/"general".
- Match the dominant language of the source text (English or Persian).

SOURCE MATERIAL:
${params.sourceText.slice(0, 12000)}`;

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    input: prompt,
    system_instruction: 'Return ONLY a JSON array matching the schema.',
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            prompt: { type: 'string' },
            answer: { type: 'string' },
            hint: { type: 'string' },
            section_hint: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
          },
          required: ['prompt', 'answer'],
        },
      },
    },
    store: false,
  });

  const rawJson = interaction.output_text?.trim() || '[]';
  let parsed: unknown = [];
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    const match = rawJson.match(/(\[[\s\S]*\])/);
    if (match) parsed = JSON.parse(match[1]);
  }

  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(
      (x): x is { prompt: string; answer: string; hint?: string; section_hint?: string; tags?: string[] } =>
        Boolean(x && typeof x === 'object' && typeof (x as { prompt?: unknown }).prompt === 'string' && typeof (x as { answer?: unknown }).answer === 'string'),
    )
    .slice(0, targetCount)
    .map((x) => ({
      prompt: x.prompt.trim().slice(0, 800),
      answer: x.answer.trim().slice(0, 2000),
      ...(typeof x.hint === 'string' && x.hint.trim() ? { hint: x.hint.trim().slice(0, 400) } : {}),
      ...(typeof x.section_hint === 'string' && x.section_hint.trim()
        ? { section_hint: x.section_hint.trim().slice(0, 120) }
        : {}),
      tags: Array.isArray(x.tags)
        ? x.tags.filter((t): t is string => typeof t === 'string')
        : params.domainTags,
    }));
}

/** Conversational active-recall coach for a single question inside a stage review chat. */
export async function generateQuestionReviewReply(params: {
  question: QuestionItem;
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
  selectedModel: ChatModelId;
  operatingRules: string;
}): Promise<{ replyText: string; modelUsed: AssistantModelLabel }> {
  const modelId = normalizeChatModelId(params.selectedModel);
  const modelLabel = getModelDisplayLabel(modelId);
  const chatHistory: ChatMessage[] = params.messages.slice(-18).map((m, idx) => ({
    id: `qr_${idx}`,
    role: m.role,
    text: m.text,
    timestamp: new Date().toISOString(),
  }));

  const targetLanguage = detectReplyLanguage(chatHistory);
  const langInstruction =
    targetLanguage === 'Persian'
      ? 'Respond in casual, natural, direct Persian (Farsi) — matching the user.'
      : 'Respond in casual, natural, direct English — matching the user.';

  const systemInstruction = `You are a sharp, friendly active-recall study partner reviewing ONE specific question with the user.

## QUESTION
${params.question.prompt}

## REFERENCE ANSWER
${params.question.answer}
${params.question.hint ? `\n## HINT\n${params.question.hint}\n` : ''}
${params.operatingRules ? `\n## USER OPERATING RULES\n${params.operatingRules}\n` : ''}
## RULES
1. ${langInstruction}
2. On the user's attempt to answer: clearly say what they got right, what's missing or wrong compared to the reference answer, and keep it crisp (no fluff or flattery).
3. On follow-up questions: answer directly and clearly, staying grounded in this concept.
4. Do NOT tell the user to click buttons or assign a stage unless briefly helpful; they already see the stage buttons right above the textbox.`;

  const fr = await callFarsiRouterChat({
    model: modelId,
    systemInstruction,
    activeChat: chatHistory,
  });
  return {
    replyText: fr.replyText.trim(),
    modelUsed: modelLabel,
  };
}

