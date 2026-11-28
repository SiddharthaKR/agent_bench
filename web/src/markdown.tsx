// A small Markdown renderer for agent answers and .md file previews. No outside package.
// It builds React elements only (never raw HTML), so model output cannot inject markup or scripts.
// Supported: headings, paragraphs, line breaks, fenced code, bullet/numbered lists (nested by indent),
// quotes, horizontal rules, tables, and inline code, bold, italic and http(s)/mailto links.
import type { ReactNode } from "react";

// ---------- inline ----------

const INLINE = /(`+)([\s\S]*?)\1|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*?)\*|(?<![\w])_([^_\s][^_]*?)_(?![\w])|\[([^\]]+)\]\(([^)\s]+)\)/g;

function safeHref(url: string): string | undefined {
	return /^(?:https?:|mailto:)/i.test(url) ? url : undefined;
}

function inline(text: string, key = "i"): ReactNode[] {
	const out: ReactNode[] = [];
	let last = 0;
	let n = 0;
	for (const m of text.matchAll(INLINE)) {
		if (m.index > last) out.push(text.slice(last, m.index));
		const k = `${key}-${n++}`;
		if (m[1]) out.push(<code key={k}>{m[2]!.trim()}</code>);
		else if (m[3] ?? m[4]) out.push(<strong key={k}>{inline(m[3] ?? m[4]!, k)}</strong>);
		else if (m[5] ?? m[6]) out.push(<em key={k}>{inline(m[5] ?? m[6]!, k)}</em>);
		else {
			const href = safeHref(m[8]!);
			out.push(href ? <a key={k} href={href} target="_blank" rel="noreferrer noopener">{inline(m[7]!, k)}</a> : <span key={k}>{m[7]}</span>);
		}
		last = m.index + m[0].length;
	}
	if (last < text.length) out.push(text.slice(last));
	return out;
}

/** Lines of a paragraph joined with <br/>, like the plain-text chat did. */
function lines(textLines: string[], key: string): ReactNode[] {
	return textLines.flatMap((line, i) => i === 0 ? inline(line, `${key}${i}`) : [<br key={`${key}br${i}`} />, ...inline(line, `${key}${i}`)]);
}

// ---------- blocks ----------

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const indentOf = (line: string) => line.match(/^\s*/)![0].replace(/\t/g, "    ").length;

function list(all: string[], start: number, key: string): { node: ReactNode; next: number } {
	const first = all[start]!.match(LIST_ITEM)!;
	const baseIndent = indentOf(all[start]!);
	const ordered = /\d/.test(first[2]!);
	const items: { text: string[]; children: string[] }[] = [];
	let i = start;
	while (i < all.length) {
		const line = all[i]!;
		if (!line.trim()) {
			// A blank line ends the list unless the next line continues it.
			const nextLine = all[i + 1];
			if (nextLine !== undefined && LIST_ITEM.test(nextLine) && indentOf(nextLine) >= baseIndent && /\d/.test(nextLine.match(LIST_ITEM)![2]!) === ordered) { i++; continue; }
			break;
		}
		const m = line.match(LIST_ITEM);
		const indent = indentOf(line);
		if (m && indent === baseIndent) {
			if (/\d/.test(m[2]!) !== ordered) break;
			items.push({ text: [m[3]!], children: [] });
		} else if (indent > baseIndent && items.length) {
			items.at(-1)!.children.push(line);
		} else break;
		i++;
	}
	const Tag = ordered ? "ol" : "ul";
	return {
		node: <Tag key={key}>{items.map((item, n) => <li key={`${key}-${n}`}>
			{inline(item.text.join(" "), `${key}-${n}`)}
			{item.children.length > 0 && blocks(item.children.map((l) => l.replace(/^\s{1,8}/, "")), `${key}-${n}c`)}
		</li>)}</Tag>,
		next: i,
	};
}

function table(rows: string[], key: string): ReactNode {
	const cells = (row: string) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
	const [head, , ...body] = rows;
	return <table key={key}>
		<thead><tr>{cells(head!).map((c, i) => <th key={i}>{inline(c, `${key}h${i}`)}</th>)}</tr></thead>
		<tbody>{body.map((row, r) => <tr key={r}>{cells(row).map((c, i) => <td key={i}>{inline(c, `${key}${r}-${i}`)}</td>)}</tr>)}</tbody>
	</table>;
}

function blocks(all: string[], key: string): ReactNode[] {
	const out: ReactNode[] = [];
	let i = 0;
	while (i < all.length) {
		const line = all[i]!;
		const k = `${key}${i}`;
		if (!line.trim()) { i++; continue; }
		const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w+-]*)/);
		if (fence) {
			const body: string[] = [];
			i++;
			while (i < all.length && !all[i]!.trim().startsWith(fence[1]!)) body.push(all[i++]!);
			i++;
			out.push(<pre key={k} className="md-code" data-lang={fence[2] || undefined}><code>{body.join("\n")}</code></pre>);
			continue;
		}
		const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
		if (heading) {
			const Tag = `h${heading[1]!.length}` as "h1";
			out.push(<Tag key={k}>{inline(heading[2]!, k)}</Tag>);
			i++;
			continue;
		}
		if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push(<hr key={k} />); i++; continue; }
		if (/^\s*>/.test(line)) {
			const quoted: string[] = [];
			while (i < all.length && /^\s*>/.test(all[i]!)) quoted.push(all[i++]!.replace(/^\s*>\s?/, ""));
			out.push(<blockquote key={k}>{blocks(quoted, `${k}q`)}</blockquote>);
			continue;
		}
		if (line.includes("|") && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(all[i + 1] ?? "")) {
			const rows: string[] = [];
			while (i < all.length && all[i]!.includes("|") && all[i]!.trim()) rows.push(all[i++]!);
			out.push(table(rows, k));
			continue;
		}
		if (LIST_ITEM.test(line)) {
			const { node, next } = list(all, i, k);
			out.push(node);
			i = next;
			continue;
		}
		const para: string[] = [];
		while (i < all.length && all[i]!.trim() && !/^\s*(`{3,}|~{3,}|#{1,6}\s|>)/.test(all[i]!) && !(para.length && LIST_ITEM.test(all[i]!))) para.push(all[i++]!);
		out.push(<p key={k}>{lines(para, k)}</p>);
	}
	return out;
}

export function Markdown({ text, className }: { text: string; className?: string }) {
	return <div className={className ? `md ${className}` : "md"}>{blocks(text.replace(/\r\n?/g, "\n").split("\n"), "b")}</div>;
}
