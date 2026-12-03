/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Sneal4you
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Lógica del traductor sin dependencias de Discord, para poder probarla con node.

export interface Translation {
    text: string;
    source: string | null;
}

export type Requester = (text: string, source: string, target: string) => Promise<Translation>;

export interface ChatMessage {
    id: string;
    type: number;
    content: string;
    author?: { id: string; bot?: boolean; };
}

// Elementos de una línea que no se traducen: enlaces, código, emojis, menciones, comandos y fechas
const INLINE = /\[[^\]\n]*\]\(<?https?:\/\/[^\s)>]+>?\)|`[^`\n]+`|<a?:\w+:\d+>|<(?:@[!&]?|#)\d+>|<\/[^<>:]+:\d+>|<t:-?\d+(?::[tTdDfFR])?>|<id:[\w-]+>|<https?:\/\/[^\s>]+>|https?:\/\/\S+|@everyone\b|@here\b/g;
// Bloques de código y marcas de spoiler: parten el texto y se quedan donde están
const CUTS = /(```[\s\S]*?```|\|\|)/;
const PROTECTED = new RegExp(`\`\`\`[\\s\\S]*?\`\`\`|\\|\\||${INLINE.source}`, "g");
// Cita, título, lista o texto pequeño al principio de una línea
const LINE_PREFIX = /^[ \t]*(?:(?:>>>|>|-#|#{1,3}|[-*]|\d+\.)(?:[ \t]+|$))*/;

// Risas y abreviaturas de chat: no indican idioma y Google las traduce mal ("jaja" -> "huevos")
const NOISE = /^(?:a?(?:ja|je|ji|ha|he){2,}[hj]?|js(?:js)+|kk+|lol+|lmao+|xd+|gg(?:wp)?|wp|np|ty|thx|brb|idk|afk|omg|wtf|mdr|ptdr)$/i;

export const countLetters = (text: string) => text.match(/\p{L}/gu)?.length ?? 0;

/** El texto sin elementos protegidos ni risas: lo que realmente indica un idioma. */
export function meaningfulText(text: string) {
    return text
        .replace(PROTECTED, " ")
        .split(/\s+/)
        .filter(word => {
            const letters = word.replace(/\P{L}/gu, "");
            return letters.length > 0 && !NOISE.test(letters);
        })
        .join(" ");
}

export const isBotCommand = (text: string) => /^\s*[!./$?][a-z]/i.test(text);

const baseCode = (code: string) => code.split("-")[0].toLowerCase();

export const sameLanguage = (a: string, b: string) => baseCode(a) === baseCode(b);

const squash = (text: string) => text.toLowerCase().replace(/[\s\p{P}]/gu, "");

/** Iguales salvo mayúsculas, espacios y puntuación. */
export const sameText = (a: string, b: string) => squash(a) === squash(b);

// ---------- Reconocimiento local de español e inglés ----------

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

// Google falla con la jerga corta ("ok" o "toy" -> inglés, "na aki" -> tagalo), así que el español
// y el inglés se reconocen aquí. Las palabras casi inequívocas valen 2 y las ambiguas 1; hacen falta 2.
const SPANISH = words(`qué cómo dónde cuándo estoy estás estáis estas está tengo tienes tiene tenemos puedo puedes podemos
    quiero quieres hola holi gracias vale tío tio tía ahora muy hay oye aquí aki ahí allí weno wey güey órale orale
    ahorita chido joder hostia ostia coño porfa porfi ayuda bueno buena buenas buenos eres luego también tambien tmb vienes
    voy necesito alguien nadie buah jolin guay mola flipas chaval chavales sí sé sisi ke listo pero pq xq vamos hago
    haces hacemos funciona funcionan arranca pásame pasame`);
const SPANISH_WEAK = words(`que q k el los las una un por para con como esto esta eso ese bien yo todo todos nada algo
    hoy claro venga pues pos entonces mira dale ni pa na va vamo gente nos mi tu sus del al lo le te se más mas menos
    mucho poco tan así asi solo siempre nunca antes después despues todavía todavia casi genial perfecto soy porque
    ver ase aqui ahi alli toy tas tal dise dises sii dime dimelo dímelo pasa hace hacer`);
const ENGLISH = words(`the you your you're youre i'm i'll i've it's that's what's there's let's we're you'll don't dont
    doesn't can't cant won't didn't isn't aren't wasn't haven't what this that with have has would could should they them
    their because there please pls thanks hello anyone someone gonna wanna gotta lemme lmk wsg ight yeah yep nope hey
    sure how why when where who does did yes`);
const ENGLISH_WEAK = words(`i is it to of and are was were be been will my we not just like for but so get got know
    think want need help now later today tomorrow night guys good great wait u ur can do here see back im nah fam hi`);
// Palabras de otros idiomas parecidos: si aparecen, decide Google
const OTHER = words(`je j'ai c'est pas suis avec vous nous mais très tres bonjour merci salut ça aussi moi toi ouais quoi
    não nao você voce vc vcs obrigado obrigada então entao muito isso tudo eu meu minha uma valeu jogar hoje oi né
    ciao sono perché perche anche questo quello sì della nella stasera vieni
    ich nicht und auch nein danke bitte hallo heute weiß wie ist ik niet een het
    amb però gràcies això molt avui doncs`);

export function languageScores(text: string) {
    const found = new Set(
        (text.toLowerCase().replace(/’/g, "'").match(/[\p{L}']+/gu) ?? [])
            .map(word => word.replace(/(\p{L})\1{2,}/gu, "$1")) // "holaaa" -> "hola"
    );
    let es = /[¿¡]/.test(text) ? 2 : 0;
    let en = 0;
    let englishWords = 0;
    let other = false;

    for (const word of found) {
        if (OTHER.has(word)) other = true;
        es += SPANISH.has(word) || word.includes("ñ") ? 2 : SPANISH_WEAK.has(word) ? 1 : 0;
        const points = ENGLISH.has(word) ? 2 : ENGLISH_WEAK.has(word) ? 1 : 0;
        en += points;
        if (points) englishWords++;
    }

    return { es, en, englishWords, other };
}

/** "es" o "en" si el texto lo es claramente; null si hay que preguntar a Google. */
export function localLanguage(text: string) {
    const { es, en, other } = languageScores(text);
    if (other) return null;
    if (es >= 2 && es > en) return "es";
    if (en >= 2 && en > es) return "en";
    return null;
}

// ---------- Idioma de una conversación ----------

// Fuera de esta lista, lo normal es que Google haya confundido jerga con un idioma raro
const PLAUSIBLE = words("en es fr de it pt nl ca gl pl ru uk tr sv no nb da fi el cs ro hu ar he iw zh ja ko th");
const NON_LATIN = words("ru uk el ar he iw zh ja ko th");
// Google confunde frases cortas en español con estos
const LOOKALIKES = words("pt gl ca it");
const MIN_LOOKALIKE_LETTERS = 30;
// Un texto latino más corto no se consulta (la respuesta no es fiable), salvo que tenga palabras de otro idioma
const MIN_DETECTION_LETTERS = 10;
const MIN_OTHER_LETTERS = 4;

function mostlyNonLatin(text: string) {
    const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
    return latin < countLetters(text) / 2;
}

export function needsDetection(text: string) {
    if (localLanguage(text) !== null) return false;
    const minimum = mostlyNonLatin(text) ? 2 : languageScores(text).other ? MIN_OTHER_LETTERS : MIN_DETECTION_LETTERS;
    return countLetters(text) >= minimum;
}

/** El idioma que ha respondido Google, o null si no es creíble para ese texto. */
export function acceptDetection(detected: string | null | undefined, text: string) {
    if (!detected) return null;
    const code = baseCode(detected);
    return PLAUSIBLE.has(code) && NON_LATIN.has(code) === mostlyNonLatin(text) ? detected : null;
}

export interface SampleEntry {
    id: string;
    content: string;
    text: string;
    letters: number;
    weight: number;
    fromOthers: boolean;
}

/**
 * Los mensajes recientes que dicen en qué idioma se habla, del más antiguo al más nuevo. Cuentan sobre
 * todo los de otras personas; los tuyos pesan la mitad y los de bots solo si no hay nadie más.
 */
export function buildSample(messages: readonly ChatMessage[], myId: string, botIsPartner = false) {
    const people: SampleEntry[] = [];
    const mine: SampleEntry[] = [];
    const bots: SampleEntry[] = [];

    for (let i = messages.length - 1; i >= 0 && i >= messages.length - 60 && people.length < 10; i--) {
        const message = messages[i];
        // Solo mensajes normales y respuestas
        if (message.type !== 0 && message.type !== 19) continue;
        const text = meaningfulText(message.content ?? "").slice(0, 300);
        const letters = countLetters(text);
        if (letters < 2) continue;

        const own = message.author?.id === myId;
        const list = own ? mine : message.author?.bot && !botIsPartner ? bots : people;
        if (list !== people && list.length >= (own ? 4 : 6)) continue;
        list.push({ id: message.id, content: message.content, text, letters, weight: own ? 0.5 : 1, fromOthers: !own });
    }

    const used = new Set(people.length || mine.length ? [...people, ...mine] : bots);
    const order = new Map(messages.map((message, i) => [message.id, i]));

    return {
        entries: [...used].sort((a, b) => order.get(a.id)! - order.get(b.id)!),
        othersWrote: people.length > 0
    };
}

export interface Vote {
    language: string;
    letters: number;
    weight: number;
    fromOthers: boolean;
}

/**
 * Idioma de la conversación por mayoría de mensajes, para que un solo texto pegado no la cambie.
 * `votes` va del más antiguo al más nuevo y `previous` es lo decidido hasta ahora.
 */
export function chooseLanguage(votes: readonly Vote[], othersWrote: boolean, previous: string | null) {
    // Si los demás han escrito pero nada suyo permite saber el idioma, tus mensajes no deciden por ellos
    if (othersWrote && !votes.some(vote => vote.fromOthers)) return previous;

    const tally = new Map<string, { language: string; score: number; count: number; letters: number; last: number; }>();
    votes.forEach((vote, i) => {
        const code = baseCode(vote.language);
        const entry = tally.get(code) ?? { language: vote.language, score: 0, count: 0, letters: 0, last: 0 };
        entry.score += vote.weight;
        entry.count++;
        entry.letters = Math.max(entry.letters, vote.letters);
        entry.last = i;
        tally.set(code, entry);
    });

    const candidates = [...tally].filter(([code, entry]) =>
        !LOOKALIKES.has(code) || entry.count >= 2 || entry.letters >= MIN_LOOKALIKE_LETTERS);
    if (!candidates.length) return previous;

    const best = Math.max(...candidates.map(([, entry]) => entry.score));
    const tied = candidates.map(([, entry]) => entry).filter(entry => entry.score === best);
    const kept = previous ? tied.find(entry => sameLanguage(entry.language, previous)) : undefined;
    return (kept ?? tied.sort((a, b) => b.last - a.last)[0]).language;
}

// ---------- Traducción ----------

export const googleTranslate: Requester = async (text, source, target) => {
    const url = "https://translate-pa.googleapis.com/v1/translate?" + new URLSearchParams({
        "params.client": "gtx",
        "dataTypes": "TRANSLATION",
        "key": "AIzaSyDLEeFI5OtFBwYBIoK_jj5m32rZK5CkCXA", // la misma clave pública que usa el plugin Translate de Vencord
        "query.sourceLanguage": source,
        "query.targetLanguage": target,
        "query.text": text,
    });
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Google Translate: ${res.status} ${res.statusText}`);
    const data: { translation: string; sourceLanguage?: string; } = await res.json();
    return { text: data.translation, source: data.sourceLanguage ?? null };
};

// La petición va en la URL: por encima de esto Google responde 400
const MAX_QUERY = 12_000;
const fits = (text: string) => encodeURIComponent(text).length <= MAX_QUERY;

/** Parte por frases un texto demasiado largo para una sola petición. */
export function splitForRequest(text: string) {
    if (fits(text)) return [text];

    const parts: string[] = [];
    let current = "";
    for (const sentence of text.match(/[^.!?。！？]*[.!?。！？]+\s*|[^.!?。！？]+/g) ?? [text]) {
        const characters = Array.from(sentence);
        const pieces = fits(sentence)
            ? [sentence]
            : Array.from({ length: Math.ceil(characters.length / 1000) }, (_, i) => characters.slice(i * 1000, (i + 1) * 1000).join(""));
        for (const piece of pieces) {
            if (current && !fits(current + piece)) {
                parts.push(current);
                current = "";
            }
            current += piece;
        }
    }
    if (current) parts.push(current);
    return parts;
}

type TranslateText = (body: string) => Promise<string>;

/** Aplica `translate` al texto que hay dentro, sin tocar los espacios de los lados. */
async function keepSpacing(value: string, translate: TranslateText) {
    const body = value.trim();
    if (!countLetters(body)) return value;
    const start = value.indexOf(body);
    return value.slice(0, start) + await translate(body) + value.slice(start + body.length);
}

/** Traduce una frase entera con marcadores en lugar de los elementos protegidos, para no trocearla. */
async function translateBody(body: string, translate: TranslateText) {
    if (!/@x\d/i.test(body)) {
        const tokens: string[] = [];
        const marked = body.replace(INLINE, token => ` @x${tokens.push(token) - 1} `).replace(/ {2,}/g, " ").trim();
        if (!tokens.length) return translate(body);

        const result = await translate(marked);
        const returned = [...result.matchAll(/@x(\d+)/gi)].map(match => Number(match[1]));
        if (returned.length === tokens.length && new Set(returned).size === tokens.length && returned.every(n => n < tokens.length))
            return result.replace(/@x(\d+)/gi, (_, n) => tokens[Number(n)]);
    }

    // Si Google ha perdido algún marcador, se traduce lo que queda entre los elementos
    const parts = body.split(new RegExp(`(${INLINE.source})`));
    return (await Promise.all(parts.map((part, i) => i % 2 ? part : keepSpacing(part, translate)))).join("");
}

/** Traduce línea a línea (Google a veces las une), respetando citas, listas, código y spoilers. */
export async function translateProtected(text: string, source: string, target: string, request: Requester): Promise<Translation> {
    // El idioma del mensaje es el del tramo con más letras
    let longest = 0;
    let detected: string | null = null;

    const translate: TranslateText = async body => {
        const results = await Promise.all(splitForRequest(body).map(part => request(part.trim(), source, target)));
        if (countLetters(body) > longest) {
            longest = countLetters(body);
            detected = results[0].source;
        }
        return results.map(result => result.text).join(" ");
    };

    const translateLine = async (line: string) => {
        const prefix = line.match(LINE_PREFIX)![0];
        const rest = line.slice(prefix.length);
        if (!countLetters(rest.replace(INLINE, ""))) return line;
        return prefix + await keepSpacing(rest, body => translateBody(body, translate));
    };

    const segments = await Promise.all(text.split(CUTS).map(async (segment, i) =>
        i % 2 ? segment : (await Promise.all(segment.split("\n").map(translateLine))).join("\n")));

    return { text: segments.join(""), source: detected };
}

// Un mensaje más corto que esto solo se traduce si Google detecta el idioma de la conversación
const MIN_FREE_DETECTION_LETTERS = 12;
const MIN_OUTGOING_DETECTION_LETTERS = 15;

/**
 * Si merece la pena mostrar la traducción de un mensaje.
 * `expected` es el idioma de la conversación; null cuando se pide a mano y vale cualquier idioma.
 */
export function isUsefulTranslation(translation: Translation, content: string, myLanguage: string, expected: string | null) {
    const { source, text } = translation;
    if (source && sameLanguage(source, myLanguage)) return false;
    if (expected) {
        const original = meaningfulText(content);
        const local = localLanguage(original);
        if (local && sameLanguage(local, myLanguage)) return false;
        if (source && !sameLanguage(source, expected) && countLetters(original) < MIN_FREE_DETECTION_LETTERS) return false;
    }
    return !sameText(text, content);
}

/** False si lo que vas a enviar ya está en el idioma de destino: traducirlo "desde español" lo estropea. */
export async function needsOutgoingTranslation(content: string, myLanguage: string, target: string, request: Requester) {
    if (sameLanguage(target, myLanguage)) return false;

    const text = meaningfulText(content);
    const { es, englishWords, other } = languageScores(text);
    // Hay algo en español, aunque sea una parte (p. ej. al ampliar en una edición algo ya enviado en inglés)
    if (sameLanguage(myLanguage, "es") && es >= 2 && !other) return true;
    if (sameLanguage(target, "en") && es === 0 && englishWords >= 2 && localLanguage(text) === "en") return false;
    if (countLetters(text) < MIN_OUTGOING_DETECTION_LETTERS) return true;

    const { source } = await request(text, "auto", myLanguage);
    return !source || !sameLanguage(source, target);
}
