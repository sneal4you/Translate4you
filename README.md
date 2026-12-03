# Translate4you

Plugin de [Vencord](https://vencord.dev) que traduce conversaciones enteras de Discord. Detecta el idioma de cada chat: si es el tuyo no toca nada; si es otro, ves los mensajes traducidos dentro del propio chat y lo que envías, editas o reenvías sale en el idioma del chat.

Versión para móvil (Aliucord): [Translate4you Mobile](https://github.com/sneal4you/Translate4you-Mobile).

## Qué hace

- **Detecta el idioma de cada chat** por la mayoría de sus mensajes, sin dejarse engañar por risas, abreviaturas o un texto pegado.
- **Botón en la barra del chat** con su idioma (`EN`, `OFF`, `?`): haz clic para activar o desactivar la traducción en ese chat.
- **Etiqueta junto a cada mensaje traducido**, como `(en → es)`: haz clic para ver el original o la traducción. También están *Traducir* y *Ver original* en el menú del mensaje. Tus mensajes enviados se ven con lo que escribiste.
- **Lo que envías, editas o comentas al reenviar sale traducido** al idioma del chat. Si la traducción falla, no se envía.
- **Se respetan el formato, las menciones, los emojis, los enlaces, las marcas de tiempo y el código.**
- Usa Google Translate, sin clave.

En los ajustes del plugin eliges *Mi idioma* (`es` por defecto) y el *Idioma por defecto* (`en`) al que enviar en un chat cuyo idioma aún no se conoce.

## Instalar

Es un plugin de usuario: hace falta Vencord compilado desde su código ([guía oficial](https://docs.vencord.dev/installing/custom-plugins/)).

1. En la carpeta de Vencord: `git clone https://github.com/sneal4you/Translate4you src/userplugins/translate4you`
2. `pnpm build` y, si aún no lo tenías, `pnpm inject`.
3. Reinicia Discord y activa Translate4you en Ajustes → Vencord → Plugins.

## Créditos

Autor: Sneal4you. Licencia GPL-3.0-or-later, la misma que Vencord.
