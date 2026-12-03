# Translate4you

A [Vencord](https://vencord.dev) plugin that translates whole Discord conversations. It detects the language of each chat: if it's yours, nothing changes; if it's another one, messages are shown translated right in the chat, and what you send, edit or forward goes out in the chat's language.

Mobile version (Aliucord): [Translate4you Mobile](https://github.com/sneal4you/Translate4you-Mobile).

## Features

- **Detects each chat's language** from most of its messages, without being fooled by laughter, abbreviations or a pasted text.
- **A button in the chat bar** shows the chat's language (`EN`, `OFF`, `?`): click it to turn translation on or off for that chat.
- **A tag next to each translated message**, like `(en → es)`: click it to switch between the original and the translation. *Traducir* and *Ver original* are also in the message menu. Your own sent messages show exactly what you typed.
- **What you send, edit or add when forwarding goes out translated** into the chat's language. If the translation fails, nothing is sent.
- **Formatting, mentions, emojis, links, timestamps and code are kept.**
- Uses Google Translate, no key needed.

In the plugin settings you choose *Mi idioma* (your language, `es` by default) and *Idioma por defecto* (`en`), the language to send in when a chat's language isn't known yet. The plugin's interface is in Spanish.

## Install

It's a user plugin, so you need Vencord built from source ([official guide](https://docs.vencord.dev/installing/custom-plugins/)).

1. In your Vencord folder: `git clone https://github.com/sneal4you/Translate4you src/userplugins/translate4you`
2. `pnpm build`, and `pnpm inject` if you haven't yet.
3. Restart Discord and enable Translate4you in Settings → Vencord → Plugins.

## Credits

Author: Sneal4you. Licensed under GPL-3.0-or-later, the same as Vencord.
