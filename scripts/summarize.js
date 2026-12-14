// AI summary for the recap email: Claude reads the period's memos and returns a
// structured summary grouped into Sports / Work / Language learning / Others.
// The repo and Action logs are public: never log memo text or the summary.

const { z } = require('zod');
const { betaZodOutputFormat } = require('@anthropic-ai/sdk/helpers/beta/zod');
const { categoryFor, plainText } = require('../docs/common.js');

const MODEL = 'claude-opus-5-5';
const AREAS = ['Sports', 'Work', 'Language learning', 'Others'];
const Area = z.enum(AREAS);

const SummarySchema = z.object({
  overview: z.string(),                                 // 1–2 sentences about the whole period
  areas: z.array(z.object({
    area: Area,
    summary: z.string(),                                // 2–4 sentences
    highlights: z.array(z.string()),                    // up to 4 short bullets
  })),
  memo_areas: z.array(z.object({ id: z.number().int(), area: Area })),   // every memo, exactly once
});

const SYSTEM = `You write the summary section of a personal two-week recap email, from the user's own notes ("memos").

Group the user's activity into exactly these areas: Sports, Work, Language learning, Others.
- Sports: playing or training in any sport, matches, coaching, fitness, running; also following pro sports.
- Work: job, career, programming and technical study, side projects.
- Language learning: studying or practising any language (vocabulary, classes, apps, reading or watching to learn a language).
- Others: everything else (errands, shopping, travel, reading for fun, news, life admin).
Each memo has a category the user chose; use it as a strong hint, but decide by the memo's content.

Write in English, in the second person ("You played…"), warm but factual and concise. Keep names, places and non-English terms exactly as the user wrote them. Use only what the memos say: no guesses, advice or filler. Mention concrete facts (counts, results, decisions, next steps) when the memos give them.

Return:
- overview: 1–2 sentences on the period as a whole.
- areas: one entry per area that has at least one memo, in the order Sports, Work, Language learning, Others; summary is 2–4 sentences; highlights is at most 4 short bullet phrases (may be empty).
- memo_areas: every memo id exactly once with the area you put it in.`;

function memoLine(m, cats) {
  const d = new Date(m.created_at);
  const when = d.toLocaleString('en', { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const cat = categoryFor(m.tags, cats);
  const photos = (m.attachments || []).filter(a => (a.type || '').startsWith('image/')).length;
  const meta = [when, cat ? `category: ${cat.name}` : 'no category', m.tags?.length ? `tags: ${m.tags.map(t => '#' + t).join(' ')}` : '', photos ? `${photos} photo${photos > 1 ? 's' : ''}` : '']
    .filter(Boolean).join(' · ');
  // The leading "#category #tag" line is already in meta.
  const text = plainText(m.content).replace(/^\s*(#[\p{L}\p{N}_\-\/]+\s*)+(\n|$)/u, '').trim();
  return `<memo id="${m.id}">\n${meta}\n${text || '(no text)'}\n</memo>`;
}

function buildPrompt(memos, cats, label) {
  const catList = cats.length
    ? cats.map(c => `- ${c.icon || ''} ${c.name}: ${[c.name.replace(/\s+/g, ''), ...c.tags].map(t => '#' + t).join(' ')}`).join('\n')
    : '(none)';
  return `Recap period: ${label}\n\nThe user's categories and their tags:\n${catList}\n\nMemos (oldest first):\n${
    memos.slice().sort((a, b) => a.created_at.localeCompare(b.created_at)).map(m => memoLine(m, cats)).join('\n\n')}`;
}

// Fill in counts and make sure every memo is counted once (unassigned → Others).
function normalize(summary, memos) {
  const areaOf = new Map();
  for (const { id, area } of summary.memo_areas) if (!areaOf.has(id)) areaOf.set(id, area);
  const counts = Object.fromEntries(AREAS.map(a => [a, 0]));
  for (const m of memos) counts[areaOf.get(m.id) || 'Others']++;
  const byArea = new Map(summary.areas.map(a => [a.area, a]));
  return {
    overview: summary.overview,
    areas: AREAS.filter(a => counts[a] > 0).map(a => ({
      area: a,
      count: counts[a],
      summary: byArea.get(a)?.summary || '',
      highlights: (byArea.get(a)?.highlights || []).slice(0, 4),
    })),
  };
}

// Returns { overview, areas:[{area,count,summary,highlights}] } or null if no key / refusal / bad output.
async function summarize(memos, cats, label, client) {
  if (!memos.length) return null;
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',                      // a safety decline re-runs on a fallback model
    output_config: { effort: 'medium', format: betaZodOutputFormat(SummarySchema) },
    system: SYSTEM,
    messages: [{ role: 'user', content: buildPrompt(memos, cats, label) }],
  });
  const u = response.usage;
  console.log(`Summary: stop=${response.stop_reason}, input ${u.input_tokens} tokens, output ${u.output_tokens} tokens.`);
  if (response.stop_reason === 'refusal' || !response.parsed_output) return null;
  return normalize(response.parsed_output, memos);
}

module.exports = { summarize, buildPrompt, normalize, AREAS, SYSTEM, MODEL };
