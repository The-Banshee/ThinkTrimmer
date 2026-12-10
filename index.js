// Think Trimmer — keeps old thinking blocks from eating your context.
//  1) Prompt trimming (non-destructive): strips thinking blocks from older bot messages
//     in the prompt only. Your chat file is untouched.
//  2) Clean stored chat (destructive, optional): permanently removes saved reasoning and
//     inline <think> blocks from older messages to shrink the chat file too.
(() => {
  const MODULE = 'think_trimmer';
  const DEFAULTS = {
    enabled: true,
    stripPrompt: true,        // trim older thinking out of every outgoing prompt
    keep: 1,                  // keep thinking in this many most recent bot messages
    tags: 'think,thinking,thought,thoughts,reasoning,reason',
    extraTags: '',            // e.g. status  (strips old tracker blocks too)
    autoClean: false,         // permanently clean stored messages after each reply
  };

  const ctx = () => SillyTavern.getContext();
  const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function S() {
    const c = ctx();
    if (!c.extensionSettings[MODULE]) c.extensionSettings[MODULE] = structuredClone(DEFAULTS);
    const s = c.extensionSettings[MODULE];
    for (const k of Object.keys(DEFAULTS)) if (s[k] === undefined) s[k] = DEFAULTS[k];
    return s;
  }
  const save = () => ctx().saveSettingsDebounced();

  // A fresh regex each call (global regexes keep lastIndex state).
  function makeRe() {
    const s = S();
    const names = `${s.tags},${s.extraTags}`.split(',').map(t => t.trim()).filter(Boolean).map(esc);
    if (!names.length) return null;
    return new RegExp(`<(${names.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`, 'gi');
  }

  function strip(text) {
    const rx = makeRe();
    if (!rx || typeof text !== 'string') return text;
    const out = text.replace(rx, '').replace(/\n{3,}/g, '\n\n').trim();
    return out || text;   // never turn a message into nothing
  }

  // ---------- 1) prompt trimming ----------
  function onChatPrompt(data) {
    const s = S();
    if (!s.enabled || !s.stripPrompt || data.dryRun || !Array.isArray(data.chat)) return;
    const idx = [];
    data.chat.forEach((m, i) => { if (m && m.role === 'assistant') idx.push(i); });
    const old = idx.slice(0, Math.max(0, idx.length - s.keep));
    for (const i of old) {
      const m = data.chat[i];
      if (typeof m.content === 'string') m.content = strip(m.content);
      else if (Array.isArray(m.content)) for (const part of m.content) if (part && typeof part.text === 'string') part.text = strip(part.text);
    }
  }

  // text-completion APIs build one big string
  function onTextPrompt(data) {
    const s = S();
    if (!s.enabled || !s.stripPrompt || data.dryRun || typeof data.prompt !== 'string') return;
    const rx = makeRe();
    if (!rx) return;
    const matches = [...data.prompt.matchAll(rx)];
    const old = matches.slice(0, Math.max(0, matches.length - s.keep));
    let p = data.prompt;
    for (const m of old.reverse()) p = p.slice(0, m.index) + p.slice(m.index + m[0].length);
    data.prompt = p;
  }

  // ---------- 2) clean stored chat ----------
  function cleanStored(dry) {
    const x = ctx(), s = S();
    const chat = x.chat || [];
    const ai = [];
    chat.forEach((m, i) => { if (!m.is_user && !m.is_system) ai.push(i); });
    const old = ai.slice(0, Math.max(0, ai.length - s.keep));
    let msgs = 0, chars = 0;

    for (const i of old) {
      const m = chat[i];
      let touched = false;

      if (m.extra && m.extra.reasoning) {
        chars += m.extra.reasoning.length; touched = true;
        if (!dry) { m.extra.reasoning = ''; delete m.extra.reasoning_duration; delete m.extra.reasoning_type; }
      }
      if (Array.isArray(m.swipe_info)) {
        for (const si of m.swipe_info) {
          if (si && si.extra && si.extra.reasoning) {
            chars += si.extra.reasoning.length; touched = true;
            if (!dry) { si.extra.reasoning = ''; delete si.extra.reasoning_duration; delete si.extra.reasoning_type; }
          }
        }
      }
      if (typeof m.mes === 'string') {
        const t = strip(m.mes);
        if (t !== m.mes) { chars += m.mes.length - t.length; touched = true; if (!dry) m.mes = t; }
      }
      if (Array.isArray(m.swipes)) {
        m.swipes = m.swipes.map(sw => {
          const t = strip(sw);
          if (t !== sw) { chars += sw.length - t.length; touched = true; return dry ? sw : t; }
          return sw;
        });
      }
      if (touched) msgs++;
    }
    return { msgs, chars };
  }

  async function runClean(dry, reload) {
    const x = ctx();
    const { msgs, chars } = cleanStored(dry);
    const tok = Math.round(chars / 4);
    if (dry) {
      toastr.info(msgs ? `Would clean ${msgs} older message(s), roughly ${tok} tokens of thinking.` : 'Nothing to clean.');
      return;
    }
    if (!msgs) { if (reload) toastr.info('Nothing to clean.'); return; }
    try { await x.saveChat(); } catch (e) { console.warn('[ThinkTrimmer] saveChat failed', e); }
    if (reload) {
      toastr.success(`Cleaned ${msgs} message(s), about ${tok} tokens.`);
      try { await x.reloadCurrentChat(); } catch (e) { toastr.info('Reload the chat to see the change.'); }
    }
  }

  // ---------- settings UI ----------
  function buildSettings() {
    const s = S();
    $('#extensions_settings2').append(`
<div class="inline-drawer">
  <div class="inline-drawer-toggle inline-drawer-header">
    <b>Think Trimmer</b>
    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
  </div>
  <div class="inline-drawer-content">
    <label class="checkbox_label"><input type="checkbox" id="tt_enabled"><span>Enable</span></label>
    <label class="checkbox_label"><input type="checkbox" id="tt_stripPrompt"><span>Trim old thinking from the prompt (safe, nothing is deleted)</span></label>
    <label>Keep thinking in the last N bot messages <input type="number" id="tt_keep" class="text_pole" min="0"></label>
    <label>Tags to strip (comma separated) <input type="text" id="tt_tags" class="text_pole"></label>
    <label>Extra tags to strip, e.g. status for tracker blocks <input type="text" id="tt_extraTags" class="text_pole" placeholder="status"></label>
    <hr>
    <small>Permanent cleanup removes saved reasoning and inline thinking blocks from older messages in the chat file. It cannot be undone, so back up important chats first.</small>
    <label class="checkbox_label"><input type="checkbox" id="tt_autoClean"><span>Auto-clean stored messages after each reply</span></label>
    <div class="flex-container">
      <div class="menu_button" id="tt_preview">Preview cleanup</div>
      <div class="menu_button" id="tt_clean">Clean stored chat now</div>
    </div>
  </div>
</div>`);
    const chk = (k) => $('#tt_' + k).prop('checked', s[k]).on('change', e => { s[k] = e.target.checked; save(); });
    chk('enabled'); chk('stripPrompt'); chk('autoClean');
    $('#tt_keep').val(s.keep).on('change', e => { const v = parseInt(e.target.value, 10); if (!Number.isNaN(v) && v >= 0) { s.keep = v; save(); } });
    $('#tt_tags').val(s.tags).on('input', e => { s.tags = e.target.value; save(); });
    $('#tt_extraTags').val(s.extraTags).on('input', e => { s.extraTags = e.target.value; save(); });
    $('#tt_preview').on('click', () => runClean(true));
    $('#tt_clean').on('click', () => { if (confirm('Permanently remove old thinking from this chat?')) runClean(false, true); });
  }

  jQuery(() => {
    const x = ctx();
    const ev = x.eventTypes || x.event_types || {};
    buildSettings();
    if (ev.CHAT_COMPLETION_PROMPT_READY) x.eventSource.on(ev.CHAT_COMPLETION_PROMPT_READY, onChatPrompt);
    if (ev.GENERATE_AFTER_COMBINE_PROMPTS) x.eventSource.on(ev.GENERATE_AFTER_COMBINE_PROMPTS, onTextPrompt);
    const done = ev.CHARACTER_MESSAGE_RENDERED || ev.MESSAGE_RECEIVED;
    if (done) x.eventSource.on(done, () => { const s = S(); if (s.enabled && s.autoClean) runClean(false, false); });
    console.log('[ThinkTrimmer] loaded');
  });
})();
