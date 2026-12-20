import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  WEB_SEARCH_THRESHOLD,
  buildPreAnswerQuestions,
  buildTriStateSystemInstruction,
  resolvePreAnswerDecisionPlan,
} from '../shared/learnerLogic.ts';
import { buildTavilyQuery, formatTavilyContext } from '../server/tavily.ts';
import type { ChatMessage, Textbook } from '../shared/types.ts';

const sampleTextbook: Textbook = {
  id: 'tb_1',
  title: 'iPhone 18 Pro Max',
  subject_path: 'hardware/iphone-18-pm',
  domain_tags: ['pmic'],
  content: '# Overview\nPower rail notes.',
  archived: false,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

describe('Decision 2 Tavily web search routing', () => {
  it('includes web_search_needed question in Decision 2 plan questions', () => {
    const questions = buildPreAnswerQuestions(true, 'auto');
    assert.equal(questions.web_search_needed.type, 'noul');
    assert.ok(questions.web_search_needed.instructions.toLowerCase().includes('tavily'));
  });

  it('triggers web search when Decision 2 score meets or exceeds threshold', () => {
    const triggered = resolvePreAnswerDecisionPlan(
      { web_search_needed: { noul: WEB_SEARCH_THRESHOLD } },
      'auto',
      120,
    );
    assert.equal(triggered.web_search_triggered, true);
    assert.equal(triggered.web_search_score, WEB_SEARCH_THRESHOLD);

    const skipped = resolvePreAnswerDecisionPlan(
      { web_search_needed: { noul: WEB_SEARCH_THRESHOLD - 0.1 } },
      'auto',
      120,
    );
    assert.equal(skipped.web_search_triggered, false);
  });

  it('builds compact Tavily query from latest user message', () => {
    const shortChat: ChatMessage[] = [
      { id: '1', role: 'user', text: 'latest price?', timestamp: '2026-01-01T00:00:00.000Z' },
    ];
    assert.equal(buildTavilyQuery(shortChat, sampleTextbook), 'iPhone 18 Pro Max latest price?');

    const longChat: ChatMessage[] = [
      {
        id: '2',
        role: 'user',
        text: 'What is the latest USB PD 3.2 specification voltage range for laptops in 2026?',
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ];
    assert.equal(
      buildTavilyQuery(longChat, sampleTextbook),
      'What is the latest USB PD 3.2 specification voltage range for laptops in 2026?',
    );
  });

  it('formats Tavily results and injects them into system instruction only when present', () => {
    const formatted = formatTavilyContext({
      query: 'test query',
      answer: 'Short summary',
      results: [{ title: 'Spec Page', url: 'https://example.com/spec', content: 'Snippet text' }],
      latencyMs: 250,
    });
    assert.ok(formatted.includes('Query: test query'));
    assert.ok(formatted.includes('Summary: Short summary'));
    assert.ok(formatted.includes('https://example.com/spec'));

    const plan = resolvePreAnswerDecisionPlan({ web_search_needed: { noul: 0.9 } }, 'auto', 50);
    const withWeb = buildTriStateSystemInstruction({
      activeModelLabel: 'DeepSeek V4.1 Flash 1214',
      activeTextbook: sampleTextbook,
      retrievedState: [],
      plan,
      operatingRules: '',
      targetLanguage: 'English',
      webSearchContext: formatted,
    });
    assert.ok(withWeb.includes('LIVE WEB SEARCH RESULTS (TAVILY)'));
    assert.ok(withWeb.includes('https://example.com/spec'));

    const withoutWeb = buildTriStateSystemInstruction({
      activeModelLabel: 'DeepSeek V4.1 Flash 1214',
      activeTextbook: sampleTextbook,
      retrievedState: [],
      plan,
      operatingRules: '',
      targetLanguage: 'English',
    });
    assert.ok(!withoutWeb.includes('LIVE WEB SEARCH RESULTS (TAVILY)'));
  });
});
