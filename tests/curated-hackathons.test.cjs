const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('getAllHackathons merges live discovery feeds with previous curated hackathons without duplicates', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const scriptSliceStart = html.indexOf('function esc(value)');
  const scriptSliceEnd = html.indexOf('let activeTeamFilter = \'all\';', scriptSliceStart);
  assert(scriptSliceStart > 0 && scriptSliceEnd > scriptSliceStart, 'expected hackathon script section');

  const seed = [
    {
      name: 'Innerve 11.0',
      start: '2027-01-09T00:00:00Z',
      end: '2027-01-10T00:00:00Z',
      closes: '2027-01-02T18:29:00Z',
      website: 'https://innerve-11.devfolio.co/',
      guide: 'Live Devfolio brief'
    },
    {
      name: 'TecHacks 5.0',
      start: '2027-01-14T00:00:00Z',
      end: '2027-01-16T00:00:00Z',
      closes: '2026-12-31T18:29:00Z',
      website: 'https://techacks05.devfolio.co/',
      guide: 'Closed registration check'
    },
    {
      name: "SKYVEX '27",
      start: '2027-01-20T00:00:00Z',
      end: '2027-01-21T00:00:00Z',
      closes: '2027-01-09T18:29:00Z',
      website: 'https://skyvex.devfolio.co/',
      guide: 'Unique live Devfolio event'
    }
  ];

  const nodes = {};
  const document = {
    addEventListener() {},
    getElementById(id) {
      return nodes[id] ??= { style: {}, replaceChildren() {}, value: '' };
    }
  };
  const ctx = {
    setTimeout() {},
    setInterval() {},
    clearTimeout() {},
    URL,
    AbortController,
    document,
    window: { addEventListener() {}, scrollTo() {} },
    playAudio() {},
    allTeams: () => [],
    fetch: async url => ({ ok: true, json: async () => url.includes('github') ? seed : [] })
  };

  vm.runInNewContext(html.slice(scriptSliceStart, scriptSliceEnd) + "\nDate.now = () => Date.parse('2027-01-02T01:00:00Z');", ctx);
  await ctx.refreshEvents();

  const liveOnly = ctx.getCombinedHackathons();
  assert.equal(liveOnly.length, 3);

  const combined = ctx.getAllHackathons();
  // 62 curated - 2 duplicates overlapping with seed (Innerve 11.0, TecHacks 5.0) + 3 live = 63 total
  assert.equal(combined.length, 63);

  // Live event retains its live guide & deadline while inheriting curated techStack
  const innerve = combined.find(h => h.title === 'Innerve 11.0');
  assert(innerve);
  assert.equal(innerve.guide, 'Live Devfolio brief');
  assert(innerve.techStack.length > 0, 'live Innerve 11.0 should inherit curated techStack');

  // Unique live event and unique curated event both exist and open dossier cleanly
  const skyvex = combined.find(h => h.title === "SKYVEX '27");
  const uniai = combined.find(h => h.id === 'uniai-smart-campus-2026');
  assert(skyvex && uniai);

  ctx.openHackathon(skyvex.id);
  assert(nodes['hackathon-dossier-content'].innerHTML.includes("SKYVEX &#39;27"));

  ctx.openHackathon(uniai.id);
  assert(nodes['hackathon-dossier-content'].innerHTML.includes('UniAI Smart Campus Challenge'));
});
