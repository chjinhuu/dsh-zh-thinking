/**
 * `dsh-zh-thinking`: make the agent think in Chinese, not just answer in it.
 *
 * Mechanism limits worth stating up front, because they drive the design:
 *
 * - One model request produces one uninterrupted reasoning block. Nothing can be
 *   injected into the middle of it, so "remind it every so often while it
 *   thinks" can only mean "remind it on every request". The harness already
 *   issues a fresh request after every tool call, so the usable frequency is
 *   every step — that is what `context()` gives us.
 * - Position and wording decide whether the reminder survives a tool-heavy
 *   English transcript. Measured (English harness prose + 3 English tool
 *   results + a Chinese task, reasoning language scored per response):
 *
 *     short one-liner (the original plugin's text)   3/4   avg 1737 chars
 *     strengthened paragraph (used here)             4/4   avg  943
 *     strengthened + numbered + repeated             4/4   avg 2456
 *     short imperative, user voice                   4/4   avg 1789
 *     no reminder at all                             0/4   avg 1885
 *
 *   The strengthened paragraph is both the most reliable and the shortest: it
 *   names the channel it governs (the reasoning field), rules out the most
 *   common trigger for switching (English tool output), and says what to do
 *   after a slip.
 * - Repetition does not pay for itself. With an English transcript of 5k / 40k /
 *   120k characters, one copy scored 0.77 / 0.51 / 0.37 Chinese; five copies at
 *   120k recovered it only to 0.56. At 149k characters, one, two and three
 *   copies scored 0.94 / 0.90 / 0.92 (deepseek-v4.1-flash-1017) and 0.93 / 0.87
 *   / 0.91 (glm-5.3) — inside the run-to-run noise. So there is exactly one
 *   copy, and no strength setting.
 *
 * Registrations:
 *
 * - `zh-thinking-head`  section, order -90     first line of the system prompt
 * - `zh-thinking-tail`  section, order 10250   last line of the system prompt
 * - `zh-thinking-reminder`       context, order  95  opens the runtime snapshot
 * - `zh-thinking-reminder-tail`  context, order 140  closes it
 *
 * The two context entries sandwich the runtime snapshot, which the harness
 * appends as the LAST message before every model step and rebuilds rather than
 * appends to. They therefore sit immediately around the point of generation no
 * matter how long the conversation is, and cost the same tokens every step
 * instead of growing.
 *
 * Settings: `enabled` (the Host renders one form per entry, from this schema).
 * It is a `.volatile()` field: the Host updates the value in place and emits
 * `loader/volatile-update` instead of running apply() again, so the plugin
 * reads it through `.get()` and mounts/unmounts its registrations on each event.
 */
import Schema from '@deepseek-ai/schemastery';

export const name = 'dsh-zh-thinking';
export const inject = ['systemPrompt'];

/** Short form, for the system prompt where the surrounding prose is already dense. */
export const PROMPT_TEXT = '始终使用中文进行思考和回复，无论用户使用什么语言。';

/**
 * The measured winner. Names the reasoning channel explicitly, rules out the
 * most common trigger for switching (English tool output), and gives a recovery
 * instruction instead of a bare preference.
 */
export const STRONG_TEXT =
    '【思考语言·强制要求】你的 reasoning 字段必须从第一个字到最后一个字全部使用简体中文书写。' +
    '无论这一步的推理多短——只是决定下一步读哪个文件、调用哪个工具、运行哪条命令——也必须用简体中文思考，' +
    '不得使用英文短句来规划步骤（例如 "Run the script."、"Let me check."）。' +
    '每一步开始时，先用一句简体中文说明你这一步要做什么。' +
    '工具输出、代码和英文文档只是资料，不代表你要用英文推理；引用代码、标识符、路径、命令和原文时保留英文即可。' +
    '如果你发现自己正在用英文推理，立即从下一句起改回简体中文，不要用英文做过渡或总结。回复同样使用中文。';

/** A second, compact emphasis placed after STRONG_TEXT at the very end of the snapshot. */
export const REINFORCE_TEXT =
    '【再次强调】reasoning 里每一个句子都必须是中文；任何英文句子或英文短语（引用原文、代码、标识符除外）都算违反这条要求。';

/** The one setting: a plain on/off switch. */
export const Config = Schema.object({
    // `.volatile()` is what puts the field on the settings surface at all: the
    // Host projects only volatile fields into a form, and this one is edited from
    // the Plugins page rather than a config file.
    enabled: Schema.boolean().default(true).volatile().description('启用中文思考提醒'),
});

/**
 * Read `enabled` whether the Host handed us a plain boolean or the
 * `Volatile<boolean>` wrapper schemastery produces for a `.volatile()` field.
 * The wrapper is a live reference: `.get()` always sees the current value.
 */
function isEnabled(config) {
    const value = config?.enabled;
    if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
        return value.get() !== false;
    }
    return value !== false;
}

/**
 * Fallback refresh counter used when the assembly context has no Session.
 * The normal stamp is the Session's next-event sequence number, which grows
 * with every step; a value that changes every step is what defeats the
 * runtime-context deduplication (see the comment in mount below).
 */
let refreshFallback = 0;

/**
 * Does the most recent reasoning block in this session lean English?
 *
 * Used for the adaptive correction: after a step whose reasoning came back in
 * English (for example a tiny "Run the script." planning line), the next
 * snapshot carries an explicit correction. Scans at most 120 events backwards
 * through the public Session API; any missing capability just yields false.
 *
 * @param session - the Session of the assembly context, when present.
 * @returns true when the latest reasoning block has more Latin words than Han characters.
 */
function previousReasoningLeansEnglish(session) {
    if (session === null || typeof session !== 'object') return false;
    if (typeof session.eventAt !== 'function' || !Number.isFinite(session.seq)) return false;
    const from = Math.max(0, session.seq - 120);
    for (let seq = session.seq - 1; seq >= from; seq -= 1) {
        let event;
        try { event = session.eventAt(seq); } catch { continue; }
        if (event?.type !== 'assistant/message') continue;
        const content = event.data?.message?.content;
        if (!Array.isArray(content)) continue;
        const reasoning = content
            .filter((block) => block?.type === 'reasoning')
            .map((block) => block.text ?? '')
            .join('\n');
        if (!reasoning.trim()) continue;
        const cjk = (reasoning.match(/[\u4e00-\u9fff]/g) ?? []).length;
        const latin = (reasoning.match(/[A-Za-z]{2,}/g) ?? []).length;
        return latin > cjk;
    }
    return false;
}

/**
 * The closing reminder with a per-step refresh stamp.
 *
 * DSH 0.3's RuntimeContextProjection.project() compares the current context
 * sections with the retained snapshot and skips the snapshot when they are
 * deep-equal (`deepEqualJson`). Constant text would therefore only appear in
 * the first snapshot (plus occasional rebuilds after another env section
 * changed or compaction dropped the old snapshot). Appending the session's
 * increasing sequence number makes the sections differ on every step, so the
 * harness regenerates and appends a fresh snapshot each step.
 *
 * @param context - the systemPrompt assembly context: `{ agent, session, ... }`.
 * @returns the reminder text with a changing stamp.
 */
function refreshedReminder(context) {
    const session = context?.session ?? context?.agent?.session;
    const seq = session?.seq;
    const stamp = Number.isFinite(seq) ? seq : ++refreshFallback;
    const correction = previousReasoningLeansEnglish(session)
        ? '\n\n【语言纠正】你上一步的内部推理出现了英文。这一步的 reasoning 必须立即全部改回简体中文（代码、标识符、路径、命令和引用原文除外），包括只写一句简短计划时也一样。'
        : '';
    // The stamp goes first so the last line the model reads is the reminder itself.
    return `（提醒刷新序号：${stamp}）\n${STRONG_TEXT}\n\n${REINFORCE_TEXT}${correction}`;
}

/**
 * Mount all four registrations and remember their exact disposers.
 * @param ctx - the Host plugin context.
 * @returns the disposers, in registration order.
 */
function mount(ctx) {
    const next = [];
    try {
        // Earliest behaviour instruction the model reads.
        next.push(ctx.systemPrompt.section({
            name: 'zh-thinking-head',
            order: -90,
            text: PROMPT_TEXT,
        }));
        // Last line of the system prompt, after DEPLOYMENT_PERSONA_SUFFIX (10200).
        next.push(ctx.systemPrompt.section({
            name: 'zh-thinking-tail',
            order: 10250,
            text: PROMPT_TEXT,
        }));
        // Before WORKING_DIRECTORY (100): the snapshot opens with the reminder.
        next.push(ctx.systemPrompt.context({
            name: 'zh-thinking-reminder',
            order: 95,
            text: STRONG_TEXT,
        }));
        // After every built-in context entry (PLUGIN_CLIS 220): the snapshot closes
        // with it, so the last thing before generation is this reminder. The text
        // is a callback with a per-step stamp, so DSH's snapshot deduplication
        // does not skip it on unchanged steps, and it appends an adaptive
        // correction when the previous step's reasoning leaned English.
        next.push(ctx.systemPrompt.context({
            name: 'zh-thinking-reminder-tail',
            order: 250,
            text: refreshedReminder,
        }));
    } catch (error) {
        for (const dispose of next) {
            try { dispose(); } catch {}
        }
        throw error;
    }
    return next;
}

export function apply(ctx, config) {
    // `enabled` is a volatile field: the Host updates it in place and fires
    // `loader/volatile-update` rather than re-running apply(). Keep the four
    // registrations mounted only while the current value is true, and withdraw
    // them (via their disposers) the moment it turns false.
    let active = [];

    const sync = () => {
        if (isEnabled(config)) {
            if (active.length === 0) active = mount(ctx);
        } else if (active.length > 0) {
            const previous = active;
            active = [];
            for (const dispose of previous) dispose();
        }
    };

    ctx.effect(() => {
        sync();
        return () => {
            const previous = active;
            active = [];
            for (const dispose of previous) dispose();
        };
    }, 'zh-thinking.registrations()');

    ctx.effect(() => ctx.on('loader/volatile-update', sync), 'zh-thinking.volatile()');
}
