# Language models

cosyCMS can use a language model to help with writing, translating and drafting. Nothing is ever applied by itself: a suggestion is shown beside the current text, and nothing changes until you press **Use this**. It is all off until the owner adds a connection in Settings, Language models.

## Connections and models

A **connection** is an account or server you can reach: Anthropic, OpenAI, Ollama, or any server that speaks the OpenAI interface (LM Studio, vLLM, OpenRouter and similar). You set up each connection once, with its address and, where needed, an API key. Keys are stored encrypted and never shown again. **Test** asks the provider which models it has, and fills the model boxes with suggestions.

For Ollama and other servers on your own network, the address has to work from where cosyCMS runs, not from your computer.

A **model** is chosen separately, per job and per action, so one connection can serve a small fast model for tidying text and a larger one for translating.

## Jobs

Each job has its own connection and model:

- **Translating pages**: a first draft of a page in another language.
- **Checking translations**: updating a translation after its original changed. Falls back to the translating model.
- **Rewriting and tidying text**: actions on the text you select or on a whole field.
- **Chatting about text**: conversations about a selection, and the new-entry chat. Falls back to the rewriting model.

## About your site

Text written here (what the site is, who it is for, how it should sound) is added to every request, so suggestions are written in your voice. A few sentences is enough.

## The sparkle icon on text fields

Short text and long text fields have a sparkle icon inside or beside them. In rich text it is in the toolbar and works on what you have selected, or the whole field if nothing is. Pick an action, wait for the suggestion, and **Use this** or **Discard**.

Built-in actions fix spelling and grammar, shorten, and make text clearer. **Custom actions** are written by the owner in Settings, Language models: a name and an instruction, the collections where it appears (all by default), and its own model. An action can also send **the rest of the entry** as background, and **the entry's picture** to a model that can read images. A "Describe the picture" action that fills in alt text is an example.

**Chat about this…** opens a conversation about the text. The model may propose new wording, which shows as a suggestion with **Use this**. The conversation is kept only in your browser while the window is open, and the page is told to the model as background.

## Starting a new entry with a chat

On a new entry, **Start with a chat** opens a conversation. Say what the page is about, and the model asks a little and then proposes a draft of the text, long text, rich text and choice fields. Rich text follows the field's templates, using the starting content as a skeleton and the template's note as guidance. **Use this draft** fills the form, where you edit and save as usual. Pictures, references, numbers and dates are left for you.

## Translating

When you add a language to a page, you can have the model write the first draft. On a translation that is behind its original, **Auto update** changes only what the original changed and marks the translation up to date. See [Languages](#/help/languages).

## Pictures

Pictures are scaled down in your browser before they go to a model. The size is set in Settings, Language models, Pictures (1024 pixels by default, 0 to send as is).

## Use and limits

Settings > Models lists who used which model in the last 30 days (calls and tokens; where a provider doesn't report counts they are estimated). Below it, an owner can set the most tokens (in plus out) a person may use per day, counted per UTC day. Members who have reached it get a message and the model isn't called until midnight UTC or the limit is raised. Owners are never stopped. A call that starts under the limit may end over it. 0 means no limit.

## What leaves your server

The text you are working on, and any page text or picture you chose to send, go to the provider of the connection used. With a model on your own server, they stay with you. The activity list records that an action was run, and by which model, but not the text.

## Template actions

Not everything needs a model. **Template actions** (Settings, Template actions) fill a field from the entry's other fields with a small template, so there is nothing to pay and the result is always the same. They appear in the same little menu beside the field they fill, and you see the result before you use it.

A template is text with a field's key in braces, optionally followed by filters: `{date|year}-{title|truncate:30|slugify}`. Besides the entry's fields, `{slug}`, `{collection}`, `{locale}` and `{today}` (as 2026-12-08) are available. Filters: `slugify`, `lower`, `upper`, `title`, `trim`, `truncate:N` (at a whole word), `words:N`, `sentence` (the first one), and `year`, `month`, `day` for a date. Rich text reads as its plain words. To shorten a slug at a whole word, cut before slugifying.

An action can also run **by itself**: on the first save, or on every save. It only ever fills a text field that is empty, so nothing you typed is replaced. This works for entries made through the API or an assistant too, not only in the editor. A slug can't be filled this way, because it is never empty.
