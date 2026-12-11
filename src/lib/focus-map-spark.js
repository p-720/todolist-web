// Idea bank for the Magic Wand step ("What else?"). This is a brainstorm aid,
// not a recommendation engine: nothing here is checked for realism, because
// feasibility is decided later, on the map, by the person doing the behavior.
//
// A theme matches on aspiration keywords, generic ideas always fill in, and
// sparkIdeas() never adds anything to the swarm itself.

const THEMES = [
	{
		match: /stress|anxiet|calm|relax|overwhelm|burn ?out|panic|pressure/,
		ideas: [
			{ title: "Breathe out slowly three times when I feel the knot tighten", kind: "habit_start" },
			{ title: "Write down the one thing I'm actually worried about", kind: "habit_start" },
			{ title: "Step outside for two minutes after a hard meeting", kind: "habit_start" },
			{ title: "Put my phone in another room for the first hour of the day", kind: "habit_start" },
			{ title: "Say no to one extra commitment this week", kind: "one_time" },
			{ title: "Unfollow the accounts that make me feel behind", kind: "one_time" },
			{ title: "Stop rereading messages before I send them", kind: "habit_stop" },
			{ title: "Stop checking work chat after 8pm", kind: "habit_stop" },
		],
	},
	{
		match: /sleep|insomnia|rest|tired|bed|wake/,
		ideas: [
			{ title: "Put the phone on the charger across the room before bed", kind: "habit_start" },
			{ title: "Write tomorrow's one task on a index card before bed", kind: "habit_start" },
			{ title: "Dim the lights when the kettle goes on after dinner", kind: "habit_start" },
			{ title: "Set the alarm 15 minutes earlier, once, and see", kind: "one_time" },
			{ title: "Buy an actual alarm clock so the phone can leave", kind: "one_time" },
			{ title: "Stop scrolling in bed", kind: "habit_stop" },
			{ title: "Stop drinking coffee after 2pm", kind: "habit_stop" },
		],
	},
	{
		match: /weight|health|fit|exercise|gym|run|walk|move|strong|body/,
		ideas: [
			{ title: "Do one push-up after I brush my teeth", kind: "habit_start" },
			{ title: "Put my shoes by the door the night before", kind: "habit_start" },
			{ title: "Walk to the shop instead of driving, when it's close", kind: "habit_start" },
			{ title: "Book one session with someone who can check my form", kind: "one_time" },
			{ title: "Take the stairs today, once", kind: "one_time" },
			{ title: "Stop keeping snacks on the desk", kind: "habit_stop" },
			{ title: "Stop taking the lift for one floor", kind: "habit_stop" },
		],
	},
	{
		match: /water|drink|hydrat|sugar|eat|diet|cook|food/,
		ideas: [
			{ title: "Fill a bottle when I start work", kind: "habit_start" },
			{ title: "Put a fruit on the counter where the biscuits were", kind: "habit_start" },
			{ title: "Chop vegetables while the kettle boils", kind: "habit_start" },
			{ title: "Plan three dinners, once, on Sunday", kind: "one_time" },
			{ title: "Clear the biscuit shelf out today", kind: "one_time" },
			{ title: "Stop eating at the desk", kind: "habit_stop" },
			{ title: "Stop buying the family-size bag", kind: "habit_stop" },
		],
	},
	{
		match: /write|thesis|book|blog|novel|essay|dissertat|paper/,
		ideas: [
			{ title: "Open the document and write one sentence", kind: "habit_start" },
			{ title: "Read the last paragraph I wrote before I start", kind: "habit_start" },
			{ title: "Write 50 words with the internet off", kind: "habit_start" },
			{ title: "Make an outline in one sitting, badly", kind: "one_time" },
			{ title: "Delete the pages I'm only keeping out of guilt", kind: "one_time" },
			{ title: "Stop editing while I draft", kind: "habit_stop" },
			{ title: "Stop researching before the first paragraph exists", kind: "habit_stop" },
		],
	},
	{
		match: /learn|study|language|spanish|french|code|program|rust|python|skill|course/,
		ideas: [
			{ title: "Do one flashcard after I sit down with coffee", kind: "habit_start" },
			{ title: "Read one page of the manual before opening email", kind: "habit_start" },
			{ title: "Type one exercise from the book, no copying", kind: "habit_start" },
			{ title: "Book a lesson today", kind: "one_time" },
			{ title: "Write the topic list I keep avoiding", kind: "one_time" },
			{ title: "Stop watching tutorials instead of typing", kind: "habit_stop" },
			{ title: "Stop opening a second course before finishing one", kind: "habit_stop" },
		],
	},
	{
		match: /focus|distract|procrastinat|phone|scroll|social|twitter|instagram|tiktok|attention/,
		ideas: [
			{ title: "Put the phone face down behind the laptop lid", kind: "habit_start" },
			{ title: "Close every tab except the one I'm using", kind: "habit_start" },
			{ title: "Set a five-minute timer and start on the worst part", kind: "habit_start" },
			{ title: "Delete one app from the home screen, once", kind: "one_time" },
			{ title: "Turn off every notification except calls", kind: "one_time" },
			{ title: "Stop checking the phone in the first five minutes of work", kind: "habit_stop" },
			{ title: "Stop opening a new tab while something loads", kind: "habit_stop" },
		],
	},
	{
		match: /tidy|clean|house|home|declutter|mess|laundry|organi[sz]e/,
		ideas: [
			{ title: "Put one thing away when I stand up", kind: "habit_start" },
			{ title: "Wipe the counter while the coffee brews", kind: "habit_start" },
			{ title: "Put the shoes in the cupboard when I come in", kind: "habit_start" },
			{ title: "Clear one drawer today, just one", kind: "one_time" },
			{ title: "Take the bag of clothes to the charity shop", kind: "one_time" },
			{ title: "Stop leaving dishes in the sink overnight", kind: "habit_stop" },
			{ title: "Stop putting things down 'just for now'", kind: "habit_stop" },
		],
	},
	{
		match: /money|save|budget|spend|debt|financ|broke/,
		ideas: [
			{ title: "Open the banking app and look at the balance, no shopping", kind: "habit_start" },
			{ title: "Move £5 to savings whenever I get paid", kind: "habit_start" },
			{ title: "Write down every purchase for one week", kind: "one_time" },
			{ title: "Cancel the subscription I forgot I had", kind: "one_time" },
			{ title: "Stop buying coffee out on workdays", kind: "habit_stop" },
			{ title: "Stop saving cards in the browser", kind: "habit_stop" },
		],
	},
	{
		match: /friend|family|social|lonely|relationship|partner|kids|children|mum|dad|people/,
		ideas: [
			{ title: "Send one message to one person after breakfast", kind: "habit_start" },
			{ title: "Ask one real question before talking about myself", kind: "habit_start" },
			{ title: "Call my mum on the way to work", kind: "habit_start" },
			{ title: "Put the birthday dates in the calendar today", kind: "one_time" },
			{ title: "Invite someone over for one meal", kind: "one_time" },
			{ title: "Stop cancelling plans the same day", kind: "habit_stop" },
			{ title: "Stop answering messages with one word", kind: "habit_stop" },
		],
	},
	{
		match: /work|job|career|meeting|email|team|manager|boss|business/,
		ideas: [
			{ title: "Write the day's one thing before opening email", kind: "habit_start" },
			{ title: "Clear the inbox for ten minutes at 4pm", kind: "habit_start" },
			{ title: "Ask for the one decision a meeting needs, first", kind: "habit_start" },
			{ title: "Decline one recurring meeting that earns nothing", kind: "one_time" },
			{ title: "Write the handover doc I keep postponing", kind: "one_time" },
			{ title: "Stop starting the day in the inbox", kind: "habit_stop" },
			{ title: "Stop replying to non-urgent things instantly", kind: "habit_stop" },
		],
	},
	{
		match: /music|guitar|piano|art|draw|paint|sing|dance|craft|photo/,
		ideas: [
			{ title: "Play one chord after I sit on the sofa", kind: "habit_start" },
			{ title: "Sketch a single object while the kettle boils", kind: "habit_start" },
			{ title: "Press record on my phone for one minute", kind: "habit_start" },
			{ title: "Restring the guitar today", kind: "one_time" },
			{ title: "Pick five reference photos and put them where I work", kind: "one_time" },
			{ title: "Stop waiting for the right mood", kind: "habit_stop" },
			{ title: "Stop rerecording before I finish one take", kind: "habit_stop" },
		],
	},
];

const GENERIC = [
	{ title: "Do a two-minute version of the thing", kind: "habit_start" },
	{ title: "Ask someone who already does it how they started", kind: "one_time" },
	{ title: "Make the first step so small it's almost silly", kind: "one_time" },
	{ title: "Write the behavior on a card and stick it where I'll see it", kind: "one_time" },
	{ title: "Set the thing out the night before", kind: "habit_start" },
	{ title: "Attach it to something I already do every day", kind: "habit_start" },
	{ title: "Tell one person what I'm trying this week", kind: "one_time" },
	{ title: "Buy or borrow the one thing that makes it easier", kind: "one_time" },
	{ title: "Celebrate with a small 'yes' when I do it", kind: "habit_start" },
	{ title: "Remove one obstacle I hit every time", kind: "habit_stop" },
	{ title: "Drop the version of this that needs a perfect day", kind: "habit_stop" },
	{ title: "Stop planning and start with the smallest step", kind: "habit_stop" },
];

const KINDS = ["habit_start", "habit_stop", "one_time"];

function uniqueIdeas(ideas, exclude) {
	const seen = new Set(exclude);
	const out = [];
	for (const idea of ideas) {
		const key = idea.title.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(idea);
	}
	return out;
}

function shuffled(list, random) {
	const out = [...list];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		const swap = out[i];
		out[i] = out[j];
		out[j] = swap;
	}
	return out;
}

/**
 * A few behavior ideas across the three categories. Themed ideas for the
 * aspiration come first inside each bucket, generic ones fill in behind them.
 * Nothing is saved — the caller decides what to keep.
 */
export function sparkIdeas(aspiration, options = {}) {
	const count = Math.max(1, Number(options.count) || 6);
	const random = options.random ?? Math.random;
	const exclude = new Set((options.exclude ?? []).map((t) => String(t).trim().toLowerCase()));

	const text = String(aspiration ?? "").toLowerCase();
	const themed = THEMES.filter((theme) => theme.match.test(text)).flatMap((theme) => theme.ideas);
	const pool = uniqueIdeas([...themed, ...GENERIC], exclude);

	const buckets = new Map(KINDS.map((kind) => [kind, shuffled(pool.filter((i) => i.kind === kind), random)]));
	const order = shuffled(KINDS, random);
	const picked = [];
	while (picked.length < count) {
		let progressed = false;
		for (const kind of order) {
			const bucket = buckets.get(kind);
			if (!bucket.length) continue;
			picked.push(bucket.shift());
			progressed = true;
			if (picked.length === count) break;
		}
		// Every bucket empty: the swarm already holds every idea we have.
		if (!progressed) break;
	}
	return picked;
}
