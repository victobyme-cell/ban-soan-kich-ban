import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadEngineFromIndexHtml() {
  const html = fs.readFileSync('index.html', 'utf8');
  const startMarker = '/* === PURE_ENGINE_START === */';
  const endMarker = '/* === PURE_ENGINE_END === */';
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker);
  assert.ok(start !== -1 && end !== -1, 'Engine markers must exist in index.html');
  const code = html.slice(start, end + endMarker.length);
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  assert.ok(sandbox.ScriptDeskEngine, 'ScriptDeskEngine must be attached');
  return sandbox.ScriptDeskEngine;
}

const E = loadEngineFromIndexHtml();

test('index.html is fully self-contained (no external script/link/fetch)', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  assert.equal(/<script[^>]+src=/i.test(html), false, 'Must not load external scripts');
  assert.equal(/<link[^>]+rel=["']stylesheet["']/i.test(html), false, 'Must not load external stylesheets');
  assert.equal(/\bfetch\s*\(/i.test(html), false, 'Must not contain fetch/API calls');
});

test('auto-split produces valid <= 8s scenes matching 15/30/45/60s totals across all 4 tones', () => {
  const settings = E.getDefaultSettings();
  const continuity = E.getDefaultContinuity();
  const tones = ['ấm cúng', 'vui', 'sang trọng', 'nhanh gọn'];
  const lengths = [15, 30, 45, 60];

  for (const len of lengths) {
    for (const tone of tones) {
      const brief = {
        title: `Test ${len}s ${tone}`,
        product: 'Bánh giò nóng',
        audience: 'Khách buổi sáng',
        totalLength: len,
        tone,
        cta: 'Sáng mai ghé quán thưởng thức nhé!',
        mustInclude: E.formatPriceSummary(settings.priceList),
        mustAvoid: 'bánh bị nhão, giá đắt'
      };
      const scenes = E.generateScenesFromBrief(brief, continuity, settings);
      const total = scenes.reduce((sum, sc) => sum + sc.duration, 0);
      assert.equal(total, len, `Total should equal ${len}s`);
      for (const sc of scenes) {
        assert.ok(sc.duration >= 1 && sc.duration <= 8, 'Every scene must be 1..8s');
        assert.ok(E.countVietnameseWords(sc.caption) <= 12, `Caption exceeds 12 words: ${sc.caption}`);
        assert.ok(sc.flowPrompt.endsWith(E.FLOW_SUFFIX), 'Flow prompt must end with required suffix');
        for (const c of continuity) {
          assert.ok(sc.flowPrompt.includes(c.description), `Prompt must include continuity verbatim: ${c.name}`);
        }
      }
      const validation = E.validateScript({ brief, continuity, scenes }, settings);
      assert.equal(validation.passed, true, `Generated ${len}s/${tone} script must pass QA: ${JSON.stringify(validation.checks.filter((c) => !c.passed))}`);
    }
  }
});

test('trim notes clearly indicate where to trim 8s Flow clips', () => {
  assert.match(E.formatTrimNote(8, 'end'), /Giữ trọn 8s/);
  assert.match(E.formatTrimNote(6, 'end'), /Cắt 2s cuối/);
  assert.match(E.formatTrimNote(5, 'start'), /Cắt 3s đầu/);
  assert.match(E.formatTrimNote(6, 'middle'), /0:01–0:07/);
});

test('QA validation catches every required failure condition', () => {
  const state = E.createInitialState();
  const project = E.clone(state.projects[0]);
  const settings = E.clone(state.settings);

  // Baseline passes
  const baseVal = E.validateScript(project, settings);
  assert.equal(baseVal.passed, true);
  assert.equal(baseVal.statusLabel, 'ĐẠT');
  assert.equal(
    E.formatOneLineReport(project, baseVal),
    'KỊCH BẢN · Bánh giò nóng buổi sáng · 4 cảnh · 30s · ĐẠT'
  );

  // 1. Duration mismatch
  project.scenes[0].duration = 5;
  // 2. Caption > 12 words (14 words)
  project.scenes[0].caption = 'Một hai ba bốn năm sáu bảy tám chín mười mười một mười hai';
  // 3. Wrong price (not matching 17.000đ/cái or 6.000đ/phần)
  project.scenes[1].vo = 'Bánh giò chỉ 20.000đ/cái và giò lụa 8k thôi nhé.';
  // 4. Phone number and address
  project.scenes[2].vo = 'Gọi 0912 345 678 hoặc ghé số 12 ngõ 5 phố Huế.';
  // 5. Must-avoid phrase
  project.scenes[3].caption = 'Không lo bánh bị nhão đâu';
  // 6. Missing Flow suffix
  project.scenes[3].flowPrompt = 'Just a plain prompt without continuity or suffix';

  const failVal = E.validateScript(project, settings);
  assert.equal(failVal.passed, false);
  assert.equal(failVal.statusLabel, 'CHƯA ĐẠT');

  const checkMap = Object.fromEntries(failVal.checks.map((c) => [c.id, c]));
  assert.equal(checkMap.duration.passed, false, 'Duration mismatch should fail');
  assert.equal(checkMap.captions.passed, false, 'Caption > 12 words should fail');
  assert.equal(checkMap.prices.passed, false, 'Wrong price should fail');
  assert.equal(checkMap.noContact.passed, false, 'Phone/address should fail');
  assert.equal(checkMap.mustAvoid.passed, false, 'Must-avoid phrase should fail');
  assert.equal(checkMap.flowCompliance.passed, false, 'Missing suffix/continuity should fail');
  assert.match(E.formatOneLineReport(project, failVal), /CHƯA ĐẠT$/);
});

test('price format mismatch (17k vs 17.000đ/cái) and item-price swap are caught', () => {
  const state = E.createInitialState();
  const project = E.clone(state.projects[0]);
  project.scenes[0].vo = 'Bánh giò chỉ 17k ngon lắm.';
  const val1 = E.validateScript(project, state.settings);
  assert.equal(val1.checks.find((c) => c.id === 'prices').passed, false);

  const project2 = E.clone(state.projects[0]);
  project2.scenes[0].vo = 'Bánh giò 6.000đ/phần.';
  const val2 = E.validateScript(project2, state.settings);
  assert.equal(val2.checks.find((c) => c.id === 'prices').passed, false);
});

test('JSON export/import roundtrip and export text builders work cleanly', () => {
  const state = E.createInitialState();
  const raw = JSON.stringify(state);
  const parsed = E.parseImportedState(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.state.settings.shopName, 'Bánh Giò Bà Thủy');

  const bad = E.parseImportedState('{bad json');
  assert.equal(bad.ok, false);

  const proj = state.projects[0];
  const val = E.validateScript(proj, state.settings);
  const promptsTxt = E.buildAllPromptsExport(proj, state.settings, val);
  const shotlistTxt = E.buildPlainTextExport(proj, state.settings, val);
  assert.ok(promptsTxt.includes(E.FLOW_SUFFIX));
  assert.ok(promptsTxt.includes('START FRAME:'));
  assert.ok(shotlistTxt.includes('BẢNG PHÂN CẢNH CHI TIẾT'));
  assert.ok(shotlistTxt.includes('KỊCH BẢN · Bánh giò nóng buổi sáng · 4 cảnh · 30s · ĐẠT'));
});

test('Vietnamese non-ASCII address and phone terms (đường, địa chỉ, điện thoại) are reliably detected', () => {
  const hits = E.detectPhoneOrAddress('Ghé quán ở đường Lê Lợi hoặc xem địa chỉ: ngõ 12, gọi điện thoại 0987654321.');
  assert.ok(hits.some((h) => h.includes('đường Lê Lợi')), `Expected đường Lê Lợi hit, got: ${JSON.stringify(hits)}`);
  assert.ok(hits.some((h) => h.includes('địa chỉ:')), `Expected địa chỉ: hit, got: ${JSON.stringify(hits)}`);
  assert.ok(hits.some((h) => h.includes('điện thoại')), `Expected điện thoại hit, got: ${JSON.stringify(hits)}`);
  assert.ok(hits.some((h) => h.includes('0987654321')), `Expected phone number hit, got: ${JSON.stringify(hits)}`);

  const cleanHits = E.detectPhoneOrAddress('Sáng sớm trời se lạnh, thưởng thức bánh giò nóng lá chuối tại quán.');
  assert.equal(cleanHits.length, 0, 'Ordinary copy should not trigger false positives');
});
