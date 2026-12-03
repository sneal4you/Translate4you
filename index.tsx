/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Sneal4you
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Traductor automático por conversación: detecta el idioma de cada chat y, si no es el tuyo, muestra
// los mensajes traducidos dentro del propio chat y traduce lo que envías al idioma de la conversación.

import "./style.css";

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Logger } from "@utils/Logger";
import definePlugin, { IconComponent, OptionType } from "@utils/types";
import { Message } from "@vencord/discord-types";
import { ChannelStore, Menu, MessageStore, React, showToast, UserStore } from "@webpack/common";

import {
    acceptDetection, buildSample, chooseLanguage, googleTranslate, isBotCommand, isUsefulTranslation, localLanguage,
    meaningfulText, needsDetection, needsOutgoingTranslation, Requester, sameLanguage, sameText,
    SampleEntry, translateProtected, Translation, Vote
} from "./core";

const logger = new Logger("Translate4you");

const settings = definePluginSettings({
    myLanguage: {
        type: OptionType.STRING,
        displayName: "Mi idioma",
        description: "Código del idioma en el que escribes y lees (es = español). Las conversaciones en este idioma no se traducen",
        default: "es",
        onChange: reset
    },
    fallbackLanguage: {
        type: OptionType.STRING,
        displayName: "Idioma por defecto",
        description: "Idioma al que se traduce lo que envías si activas la traducción en un chat cuyo idioma aún no se conoce",
        default: "en",
        onChange: reset
    }
}).withPrivateSettings<{ channelModes?: Record<string, "on" | "off">; }>();

// ---------- Estado ----------

/** Idioma decidido de cada conversación. */
const languages = new Map<string, string>();
/** Respuesta de Google sobre el idioma de cada mensaje dudoso. */
const detections = new Map<string, string | null>();
const translations = new Map<string, Translation>();
const inFlight = new Map<string, Promise<void>>();
const failures = new Map<string, { attempts: number; retryAt: number; }>();
const timers = new Set<ReturnType<typeof setTimeout>>();
/** Elección manual por mensaje: true = ver traducción, false = ver original. */
const manual = new Map<string, boolean>();
/** Lo que escribiste, indexado por el texto que realmente se envió; null si dos textos dieron el mismo. */
const sentOriginals = new Map<string, { original: string; target: string; } | null>();
const warnedChannels = new Set<string>();
let blocked = { key: "", at: 0 };
let generation = 0;

const versions = new Map<string, number>();
const listeners = new Set<() => void>();

function bump(key: string) {
    versions.set(key, (versions.get(key) ?? 0) + 1);
    listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

const snapshot = (channelId?: string, messageId?: string) =>
    `${versions.get("*") ?? 0}.${versions.get(`c${channelId}`) ?? 0}.${versions.get(`m${messageId}`) ?? 0}`;

function remember<V>(map: Map<string, V>, key: string, value: V, max = 2000) {
    map.delete(key);
    map.set(key, value);
    if (map.size > max) map.delete(map.keys().next().value!);
}

function reset() {
    generation++;
    timers.forEach(clearTimeout);
    for (const collection of [timers, languages, detections, translations, inFlight, failures, manual, sentOriginals, warnedChannels])
        collection.clear();
    bump("*");
}

const messageKey = (messageId: string, content: string) => `${messageId}\n${content}`;
const sentKey = (channelId: string, content: string) => `${channelId}\n${content.trim()}`;

// ---------- Peticiones ----------

// Pocas a la vez; se atienden primero las últimas pedidas (los mensajes más recientes)
let active = 0;
const waiting: Array<() => void> = [];

async function limited<T>(task: () => Promise<T>) {
    if (active >= 4) await new Promise<void>(resolve => waiting.push(resolve));
    else active++;

    try {
        return await task();
    } finally {
        const next = waiting.pop();
        if (next) next();
        else active--;
    }
}

const request: Requester = (text, source, target) => limited(() => googleTranslate(text, source, target));

const MAX_ATTEMPTS = 3;

function canTry(key: string) {
    const failure = failures.get(key);
    return !failure || (failure.attempts < MAX_ATTEMPTS && Date.now() >= failure.retryAt);
}

function noteFailure(key: string, retry: () => void) {
    const attempts = (failures.get(key)?.attempts ?? 0) + 1;
    const delay = attempts * 60_000;
    failures.set(key, { attempts, retryAt: Date.now() + delay });
    if (attempts >= MAX_ATTEMPTS) return;

    const timer = setTimeout(() => {
        timers.delete(timer);
        retry();
    }, delay + 500);
    timers.add(timer);
}

/** Una sola petición en marcha por clave; si falla, se reintenta más tarde. */
function once(key: string, work: () => Promise<void>, retry: () => void) {
    let pending = inFlight.get(key);
    if (pending) return pending;

    const started = generation;
    pending = work()
        .then(() => void failures.delete(key))
        .catch(e => {
            logger.error("Google Translate no ha respondido", e);
            if (started === generation) noteFailure(key, retry);
            throw e;
        })
        .finally(() => {
            if (started === generation) inFlight.delete(key);
        });
    inFlight.set(key, pending);
    return pending;
}

// ---------- Idioma de la conversación ----------

const getOverride = (channelId: string) => settings.store.channelModes?.[channelId] ?? "auto";

/** Recalcula el idioma con lo que ya se sabe y devuelve los mensajes que habría que consultar. */
function evaluate(channelId: string) {
    const loaded: any = MessageStore.getMessages(channelId);
    const previous = languages.get(channelId) ?? null;
    const missing: SampleEntry[] = [];
    // Mirando historial antiguo no se cambia el idioma ya decidido
    if (loaded?.hasMoreAfter && previous) return { missing, othersWrote: true };

    const isDM = ChannelStore.getChannel(channelId)?.type === 1;
    const { entries, othersWrote } = buildSample(loaded?._array ?? [], UserStore.getCurrentUser()?.id, isDM);
    const votes: Vote[] = [];

    for (const entry of entries) {
        let language: string | null = localLanguage(entry.text);
        if (!language && needsDetection(entry.text)) {
            const key = messageKey(entry.id, entry.content);
            if (detections.has(key)) language = acceptDetection(detections.get(key), entry.text);
            else missing.push(entry);
        }
        if (language) votes.push({ ...entry, language });
    }

    const language = chooseLanguage(votes, othersWrote, previous);
    if (language && language !== previous) {
        languages.set(channelId, language);
        bump(`c${channelId}`);
    }
    return { missing, othersWrote };
}

async function detectMessage(channelId: string, entry: SampleEntry) {
    const started = generation;
    const { source } = await request(entry.text, "auto", settings.store.myLanguage);
    if (started !== generation) return;
    remember(detections, messageKey(entry.id, entry.content), source);
    evaluate(channelId);
}

/** Decide el idioma de la conversación, consultando a Google solo los mensajes dudosos. */
async function detectChannel(channelId: string, force = false): Promise<void> {
    if (getOverride(channelId) === "off") return;

    const pending = evaluate(channelId).missing.flatMap(entry => {
        const key = `d${messageKey(entry.id, entry.content)}`;
        if (!force && !inFlight.has(key) && !canTry(key)) return [];
        return [once(key, () => detectMessage(channelId, entry), () => void detectChannel(channelId))];
    });
    await Promise.allSettled(pending);
}

/** Idioma al que se traduce lo que envías en este chat, o null si el chat no se traduce. */
function getTarget(channelId: string) {
    const override = getOverride(channelId);
    if (override === "off") return null;

    const language = languages.get(channelId);
    const foreign = language && !sameLanguage(language, settings.store.myLanguage) ? language : null;
    return override === "on" ? foreign ?? settings.store.fallbackLanguage : foreign;
}

function toggleChannel(channelId: string) {
    const modes = { ...settings.store.channelModes };
    if (modes[channelId]) delete modes[channelId];
    else modes[channelId] = getTarget(channelId) ? "off" : "on";
    settings.store.channelModes = modes;
    bump(`c${channelId}`);
    void detectChannel(channelId);

    const target = getTarget(channelId);
    const how = modes[channelId] ? "" : " (automático)";
    showToast({ text: target ? `Este chat se traduce: envías en ${languageName(target)}${how}` : `Este chat no se traduce${how}` });
}

function languageName(code: string) {
    try {
        return new Intl.DisplayNames(["es"], { type: "language" }).of(code) ?? code;
    } catch {
        return code;
    }
}

// ---------- Mensajes ----------

// Normales, respuestas y respuestas a comandos; los avisos del sistema no
const TEXT_TYPES = [0, 19, 20, 23];

const isTranslatable = (message: any): message is Message =>
    !!message?.id && !!message.channel_id && !!message.author && TEXT_TYPES.includes(message.type)
    && typeof message.content === "string" && /\p{L}/u.test(message.content);

const isOwn = (message: Message) => message.author.id === UserStore.getCurrentUser()?.id;

function ensureTranslation({ id, content }: { id: string; content: string; }) {
    const key = messageKey(id, content);
    if (translations.has(key)) return Promise.resolve();

    return once(`t${key}`, async () => {
        const started = generation;
        const result = await translateProtected(content, "auto", settings.store.myLanguage, request);
        if (started !== generation) return;
        remember(translations, key, result);
        bump(`m${id}`);
    }, () => bump(`m${id}`));
}

interface View {
    /** Texto que sustituye al del mensaje, o null para dejarlo como está. */
    text: string | null;
    label: string | null;
    title: string;
}

const UNCHANGED: View = { text: null, label: null, title: "" };

function getView(message: any): View {
    if (!isTranslatable(message)) return UNCHANGED;

    const { id, channel_id: channelId, content } = message;
    const target = getTarget(channelId);
    const choice = manual.get(id);
    if (choice === undefined && !target) return UNCHANGED;
    const show = choice ?? true;
    const my = settings.store.myLanguage;

    // Tus propios envíos traducidos se muestran con el texto exacto que escribiste
    const sent = isOwn(message) ? sentOriginals.get(sentKey(channelId, content)) : null;
    if (sent) {
        return show
            ? { text: sent.original, label: `(${my} → ${sent.target})`, title: `Se envió en ${languageName(sent.target)}. Clic para ver lo enviado` }
            : { text: null, label: "(ver mi texto)", title: "Clic para ver lo que escribiste" };
    }

    const entry = translations.get(messageKey(id, content));
    if (!entry || !isUsefulTranslation(entry, content, my, choice ? null : target)) return UNCHANGED;

    return show
        ? { text: entry.text, label: `(${entry.source ?? "?"} → ${my})`, title: `Traducido del ${languageName(entry.source ?? "und")}. Clic para ver el original` }
        : { text: null, label: "(ver traducción)", title: "Clic para ver la traducción" };
}

/** Pide lo que haga falta para pintar un mensaje: idioma del chat y, si toca, su traducción. */
function requestFor(message: any) {
    if (!isTranslatable(message)) return;

    const { id, channel_id: channelId, content } = message;
    void detectChannel(channelId);

    const choice = manual.get(id);
    if (!(choice ?? getTarget(channelId) !== null)) return;
    if (isOwn(message) && sentOriginals.get(sentKey(channelId, content))) return;

    const text = meaningfulText(content);
    const local = localLanguage(text);
    if (!text || (!choice && local && sameLanguage(local, settings.store.myLanguage))) return;
    if (!canTry(`t${messageKey(id, content)}`)) return;

    ensureTranslation(message).catch(() => { });
}

async function toggleMessage(message: Message) {
    const show = getView(message).text === null;
    manual.set(message.id, show);
    bump(`m${message.id}`);

    if (!show || sentOriginals.get(sentKey(message.channel_id, message.content))) return;

    failures.delete(`t${messageKey(message.id, message.content)}`);
    try {
        await ensureTranslation(message);
        if (getView(message).text === null) showToast({ text: `Este mensaje ya está en ${languageName(settings.store.myLanguage)}` });
    } catch {
        manual.delete(message.id);
        showToast({ text: "No se ha podido traducir el mensaje", variant: "critical" });
    }
}

// ---------- Envío ----------

type Kind = "envío" | "edición" | "reenvío";

/** El chat no tiene idioma conocido: se envía tal cual avisando; si falló la consulta, hace falta otro Enter. */
function sendUndetected(channelId: string, original: string, kind: Kind) {
    const { missing, othersWrote } = evaluate(channelId);
    const failed = missing.some(entry => failures.has(`d${messageKey(entry.id, entry.content)}`));

    if (failed && kind !== "reenvío") {
        const key = `${channelId}\n${original}`;
        if (blocked.key === key && Date.now() - blocked.at < 15_000) return;
        blocked = { key, at: Date.now() };
        showToast({ text: "No se ha podido detectar el idioma del chat. Pulsa Enter otra vez para enviarlo sin traducir", variant: "critical" });
        return { cancel: true };
    }

    if (othersWrote && !warnedChannels.has(channelId)) {
        warnedChannels.add(channelId);
        showToast({ text: "Idioma de este chat sin detectar: se envía sin traducir (puedes forzarlo con el botón de traducir)" });
    }
}

async function translateOutgoing(channelId: string, message: { content: string; }, kind: Kind) {
    const original = message.content;
    if (!original || !meaningfulText(original) || isBotCommand(original) || getOverride(channelId) === "off") return;

    // Con el idioma ya decidido no se espera a Google; sin decidir, sí, y se reintenta lo que falló
    const known = languages.has(channelId);
    const detecting = detectChannel(channelId, !known);
    if (!known) await detecting;

    const target = getTarget(channelId);
    if (!target) return languages.has(channelId) ? undefined : sendUndetected(channelId, original, kind);

    const fail = (reason: string) => {
        const outcome = kind === "reenvío" ? "el comentario se envía sin traducir"
            : `el mensaje no se ha ${kind === "edición" ? "guardado" : "enviado"}`;
        showToast({ text: `${reason}: ${outcome}`, variant: "critical" });
        return { cancel: true };
    };

    try {
        const my = settings.store.myLanguage;
        if (!await needsOutgoingTranslation(original, my, target, request)) return;

        const { text } = await translateProtected(original, my, target, request);
        if (sameText(text, original)) return;
        if (text.length > (UserStore.getCurrentUser()?.premiumType === 2 ? 4000 : 2000))
            return fail("La traducción supera el límite de Discord, divide el mensaje");

        message.content = text;
        if (kind !== "edición") {
            const key = sentKey(channelId, text);
            const previous = sentOriginals.get(key);
            const ambiguous = previous === null || (previous !== undefined && previous.original !== original);
            remember(sentOriginals, key, ambiguous ? null : { original, target }, 500);
        }
    } catch (e) {
        logger.error("No se pudo traducir el mensaje a enviar", e);
        return fail("No se ha podido traducir");
    }
}

// ---------- Interfaz ----------

const TranslateIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg viewBox="0 96 960 960" height={height} width={width} className={className}>
        <path fill="currentColor" d="m475 976 181-480h82l186 480h-87l-41-126H604l-47 126h-82Zm151-196h142l-70-194h-2l-70 194Zm-466 76-55-55 204-204q-38-44-67.5-88.5T190 416h87q17 33 37.5 62.5T361 539q45-47 75-97.5T487 336H40v-80h280v-80h80v80h280v80H567q-22 69-58.5 135.5T419 598l98 99-30 81-127-122-200 200Z" />
    </svg>
);

let hookSeen = false;
let tagSeen = false;

/** Sustituye el contenido que Discord va a pintar. Se llama dentro de un hook de React de Discord. */
function useDisplayMessage(message: any) {
    const version = React.useSyncExternalStore(subscribe, () => snapshot(message?.channel_id, message?.id));

    React.useEffect(() => {
        if (!hookSeen) {
            hookSeen = true;
            logger.info("Parche de contenido activo");
        }
        try {
            requestFor(message);
        } catch (e) {
            logger.error("Error al preparar un mensaje", e);
        }
    }, [message?.id, message?.channel_id, message?.content, version]);

    let text: string | null = null;
    try {
        text = getView(message).text;
    } catch (e) {
        logger.error("Error al mostrar un mensaje", e);
    }

    return React.useMemo(() => {
        if (text === null) return message;
        // Los resultados de búsqueda traen el texto ya preparado: hay que quitarlo para ver la traducción
        const changes = { content: text, customRenderedContent: undefined };
        return typeof message.merge === "function"
            ? message.merge(changes)
            : Object.assign(Object.create(Object.getPrototypeOf(message)), message, changes);
    }, [message, text]);
}

const TranslationTag = ErrorBoundary.wrap(({ message }: { message: Message; }) => {
    React.useSyncExternalStore(subscribe, () => snapshot(message.channel_id, message.id));
    React.useEffect(() => {
        if (!tagSeen) {
            tagSeen = true;
            logger.info("Parche de etiqueta activo");
        }
    }, []);

    const view = getView(message);
    if (!view.label) return null;

    return (
        <span
            className="vc-translate4you-tag"
            role="button"
            title={view.title}
            onClick={e => {
                e.stopPropagation();
                toggleMessage(message);
            }}
        >
            {view.label}
        </span>
    );
}, { noop: true });

const TranslateChatButton: ChatBarButtonFactory = ({ channel, isAnyChat }) => {
    React.useSyncExternalStore(subscribe, () => snapshot(channel.id));
    React.useEffect(() => void detectChannel(channel.id), [channel.id]);

    if (!isAnyChat) return null;

    const override = getOverride(channel.id);
    const target = getTarget(channel.id);
    const language = languages.get(channel.id);

    const badge = target ?? (override === "off" ? "off" : language ?? "?");
    const status = target
        ? `Traduciendo este chat: envías en ${languageName(target)}`
        : override === "off"
            ? "Traducción desactivada en este chat"
            : language
                ? `Conversación en ${languageName(language)}: no se traduce`
                : "Idioma aún sin detectar: no se traduce";
    const action = override !== "auto" ? "volver a automático" : target ? "desactivar aquí" : "activar aquí";

    return (
        <ChatBarButton tooltip={`${status}. Clic para ${action}`} onClick={() => toggleChannel(channel.id)}>
            <span className={target ? "vc-translate4you-button vc-translate4you-active" : "vc-translate4you-button"}>
                <TranslateIcon />
                <span className="vc-translate4you-badge">{badge.split("-")[0].toUpperCase()}</span>
            </span>
        </ChatBarButton>
    );
};

const messageContextMenu: NavContextMenuPatchCallback = (children, { message }: { message: Message; }) => {
    if (!isTranslatable(message)) return;
    const group = findGroupChildrenByChildId("copy-text", children);
    if (!group) return;

    group.splice(group.findIndex(c => c?.props?.id === "copy-text") + 1, 0, (
        <Menu.MenuItem
            id="vc-translate4you"
            label={getView(message).text === null ? "Traducir" : "Ver original"}
            icon={TranslateIcon}
            leadingAccessory={{ type: "icon", icon: TranslateIcon }}
            action={() => toggleMessage(message)}
        />
    ));
};

export default definePlugin({
    name: "Translate4you",
    description: "Detecta el idioma de cada conversación: si no es el tuyo, traduce los mensajes dentro del chat y traduce lo que envías.",
    authors: [{ name: "Sneal4you", id: 876078032601878538n }],
    tags: ["Chat", "Utility"],
    settings,

    patches: [
        {
            // El hook con el que Discord prepara el texto de cada mensaje
            find: 'location:"useMessageRenderedContent"',
            replacement: {
                match: /function\((\i),\i\)\{(?=let.{0,100}?location:"useMessageRenderedContent")/,
                replace: "$&$1=$self.useDisplayMessage($1);"
            }
        },
        {
            // Etiqueta junto a "(editado)"
            find: ".SEND_FAILED,",
            replacement: {
                match: /\{message:(\i),compact:\i,location:\i\.\i\.WITH_CONTENT\}\)/,
                replace: "$&,$self.renderTag($1)"
            }
        },
        {
            // El comentario de un reenvío no pasa por el envío normal
            find: "Unable to find original channel for message",
            replacement: {
                match: /await (\i\.\i)\.sendMessage\((\i)\.id,(\i\.\i\.parse\(\2,\i\)),!1,(\{location:\i\.\i\.FORWARDING,flags:\i\})\)/,
                replace: "await $self.sendForwardComment($2.id,$3,vcMessage=>$1.sendMessage($2.id,vcMessage,!1,$4))"
            }
        }
    ],

    useDisplayMessage,
    renderTag: (message: Message) => <TranslationTag key="vc-translate4you" message={message} />,

    async sendForwardComment(channelId: string, message: { content: string; }, send: (message: { content: string; }) => unknown) {
        await translateOutgoing(channelId, message, "reenvío").catch(e => logger.error("No se pudo traducir un reenvío", e));
        return send(message);
    },

    contextMenus: {
        "message": messageContextMenu
    },

    chatBarButton: {
        icon: TranslateIcon,
        render: TranslateChatButton
    },

    messagePopoverButton: {
        icon: TranslateIcon,
        render(message: Message) {
            if (!isTranslatable(message)) return null;

            return {
                label: getView(message).text === null ? "Traducir" : "Ver original",
                icon: TranslateIcon,
                message,
                channel: ChannelStore.getChannel(message.channel_id),
                onClick: () => toggleMessage(message)
            };
        }
    },

    onBeforeMessageSend: (channelId, message) => translateOutgoing(channelId, message, "envío"),

    onBeforeMessageEdit(channelId, messageId, message) {
        // Discord llega hasta aquí aunque no se haya cambiado nada
        if (message.content === MessageStore.getMessage(channelId, messageId)?.content) return;
        manual.delete(messageId);
        return translateOutgoing(channelId, message, "edición");
    },

    stop: reset
});
