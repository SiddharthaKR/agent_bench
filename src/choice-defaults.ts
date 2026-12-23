// RFSoC board t01 (failed every graded round): "which frequencies can I choose?" was answered with the values in use
// (LMK 245.76 MHz, LMX 491.52 MHz, read from notebook prose) and nothing about which values can be chosen; the accepted
// values are named where the value goes (xrfclk and its LMK/LMX register files), which was never followed. A replay of
// all 13 real t01 traces showed the def with those defaults was never in any tool result, so this judges the answer
// against the request, not against a def: when the request asks what can be chosen and the answer states values but
// says nothing about choosing (no choices, options, alternatives between values, or a stated single choice or unknown),
// the answer gets one reminder. Advice only: nothing is withheld.
const ASKS_CHOICES = /\b(?:which|what)\b[^.?!\n]*\b(?:can|could|may)\s+(?:I|we|you)\s+(?:choose|pick|select|set|use)\b|\b(?:available|allowed|supported|valid|possible)\s+(?:values|options|choices|frequencies|settings|rates|modes)\b|選べ|選択でき|選択肢|設定でき/i;
/** Values with a unit; bare decimals count only when the answer gives no value with a unit (a version is not a setting). */
const UNIT_VALUE = /(?<![\w.])(-?\d+(?:\.\d+)?)\s*([kMG]?Hz|[munp]?s|bits?|[MG]SPS)\b/g;
const DECIMAL = /(?<![\w.:])(-?\d+\.\d+)(?![\w.])/g;
/** The answer speaks to the choice: names choices or options, offers alternatives between values, or says the default is the only choice or that the choices are unknown. */
const ADDRESSES_CHOICE = /\b(?:choices?|choose|options?|selectable|alternatives?|accepted|supported|can\s+be\s+set\s+to|either)\b|\d\s*(?:[kMG]?Hz)?\s*(?:\bor\b|\/)\s*\d|\bno\s+other\b|\bnot\s+(?:configurable|selectable)\b|\b(?:fixed|hard-?coded)\b|\bunknown\b|\b(?:did|could)\s*(?:not|n't)\s+find\b|\bnot\s+found\b|選択|選べ|のみ|だけ(?:です|が|を)|固定|不明|見つかりませんでした|見つからなかった|または/i;

export interface ChoicesUnanswered { values: string[] }

export function choicesUnanswered(prompt: string, answer: string): ChoicesUnanswered | undefined {
	if (!ASKS_CHOICES.test(prompt) || ADDRESSES_CHOICE.test(answer)) return undefined;
	const withUnit = [...answer.matchAll(UNIT_VALUE)].map((m) => m[1]!);
	const stated = withUnit.length ? withUnit : [...answer.matchAll(DECIMAL)].map((m) => m[1]!);
	return stated.length ? { values: [...new Set(stated)] } : undefined;
}

export function choicesReminder(found: ChoicesUnanswered, ja: boolean): string {
	const values = found.values.join(", ");
	return ja
		? `依頼は選べる値を尋ねていますが、回答は使われている値 (${values}) を述べるだけで、どの値を選べるかに触れていません。その値が渡される先 (受け取る関数と、そこで受け付ける値を示すファイル・表・チェック) をたどってください。現在の値と見つけた選択肢を場所とともに答え、選択肢の一覧が見つからなければそう書いてください。`
		: `The request asks which values can be chosen, but your answer gives only the values in use (${values}) and says nothing about which can be chosen. Follow where the value is passed (the function that receives it, and any files, tables or checks there that name accepted values). Then answer with the current values and the choices you found, citing where; if you cannot find a list of choices, say so.`;
}
