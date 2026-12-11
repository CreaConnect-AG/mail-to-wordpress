# mail-to-wordpress

Azure Function project that receives email content from a mail automation flow and creates WordPress drafts.

The project supports two processing flows:

- `processMailToWordPress`: uses the email as source material, can perform OpenAI web search, rewrites the content into a new editorial WordPress draft, assigns categories and tags, stores ACF lead and best-category fields, creates a Midjourney prompt field, adds sources, and can optionally generate a featured image.
- `processOriginalMailToWordPress`: keeps the original title, lead, and article text from the email, assigns categories and tags, stores ACF lead and best-category fields, creates a Midjourney prompt field, and can optionally generate a featured image.

## Processing overview

### Rewrite flow

Route:

```text
/api/process-mail-to-wordpress
```

This flow creates a new editorial article from the incoming email.

Main steps:

1. Receive email data from Power Automate.
2. Validate sender, subject, and email body.
3. Normalize `text_body` or convert `html_body` to plain text.
4. Read optional `additional_instructions`.
5. Send source text, metadata, category options, and optional additional instructions to OpenAI.
6. OpenAI performs the editorial rewrite and, when enabled, web research.
7. The result is validated and enriched with resolved categories, tags, and a Midjourney prompt.
8. A WordPress draft is created.
9. ACF fields for lead, summary, best category, and Midjourney prompt are stored.
10. A featured image can optionally be generated and assigned.

### Original-mail flow

Route:

```text
/api/process-original-mail-to-wordpress
```

This flow keeps the original title, lead, and article text from the email.

The title is taken directly from the email subject. Lead and article text are extracted from mandatory visible text markers, without AI recognition or rewriting. OpenAI only assigns categories and tags and generates location values, image prompts and a separate short summary from the extracted article.

### Required original-mail format

This format applies **only to `processOriginalMailToWordPress`**. The rewrite/news flow remains unchanged and does not require markers.

Put the complete article title in the email subject. It is preserved, including any `AW:` or `WG:` prefix; title and lead are not subject to the previous AI output length limits.

Use the following visible text in the email body. Markers may be on their own lines or directly next to the enclosed text:

```text
[LEAD]
The original lead goes here.
[/LEAD]

[TEXT]
The first article paragraph goes here.

Another paragraph.

[TITEL]
A section heading
[/TITEL]
The paragraph directly following the heading.

Another paragraph in this section.
[/TEXT]
```

- Exactly one nonempty `[LEAD]...[/LEAD]` block must precede exactly one nonempty `[TEXT]...[/TEXT]` block.
- Markers are case-insensitive and allow whitespace inside the brackets, including around the closing slash. For example, `[lead]Lead text[/lead]` and `[ LEAD ]Lead text[ / lead ]` are accepted. Zero or more nonempty `[TITEL]...[/TITEL]` section-heading blocks may occur inside `[TEXT]`. The previous `[ZWISCHENTITEL]...[/ZWISCHENTITEL]` spelling remains supported with identical formatting. `[TITEL]` only marks section headings; the article title still comes exclusively from the email subject.
- In plain text, separate paragraphs with a blank line. In HTML emails, paragraph elements and line breaks are read before extracting markers; visual bold/italic formatting is not used to infer roles.
- In article text, repeated blank lines and empty mail paragraphs (including whitespace-only or invisible-space paragraphs) collapse to a single paragraph gap. No gap remains no gap, and a single line break remains a single line break. No empty `<p>` elements are emitted. Lead normalization remains unchanged.
- Article paragraphs become `<p>` elements. A section heading and its following paragraph become `<p><strong>Heading</strong><br>Paragraph</p>`, with no blank paragraph between them. A heading without a following paragraph (at the end or before another heading) becomes its own bold paragraph: `<p><strong>Heading</strong></p>`.
- Only the marked lead and text are article content. Signatures and other content outside the blocks are ignored for article creation and AI enrichment. The separate `email_text` field still records the complete original email, including markers.
- The lead is stored in both the configured ACF lead field and the WordPress excerpt. The title and lead are not duplicated in the article body. Article wording and order are preserved; only whitespace and HTML escaping are normalized. Source lines and standalone URLs inside `[TEXT]` are retained.
- A nonempty `html_body` is authoritative when both body versions are supplied; `text_body` is used when HTML is absent. Invalid markers in the chosen body never trigger a fallback to another version or AI guessing.
- Missing, empty, duplicated, incorrectly nested or incorrectly ordered blocks produce HTTP 400 at `parse_original_mail`, before OpenAI calls, image generation or WordPress writes. Existing unmarked original mails are no longer accepted. Error responses retain the existing `success`, `message`, `failed_step` and `correlation_id` fields for Power Automate.

Power Automate can keep sending the existing `subject`, `html_body` and/or `text_body` fields. Send the complete body, not `bodyPreview`. No new request fields, WordPress fields or environment variables are required. Links are retained as visible text, not as original HTML markup; this format describes paragraphs and section headings, not rich layouts such as tables.

At the moment, `additional_instructions` are used by the rewrite flow only.

## Request body

### Rewrite flow request

```json
{
  "from": "newsletter@example.com",
  "subject": "Example mail subject",
  "text_body": "Plain text email content.",
  "html_body": "",
  "additional_instructions": "Optional article-specific instructions."
}
```

### Required fields

For `processMailToWordPress`:

- `subject`
- either `text_body` or `html_body`

For `processOriginalMailToWordPress`:

- `subject`
- either `text_body` or `html_body`

### Optional fields

#### `additional_instructions`

Optional article-specific instructions for the rewrite flow.

Example:

```json
{
  "additional_instructions": "Mention why this topic is relevant for a Swiss real estate news website."
}
```

Rules:

- Used only by `processMailToWordPress`.
- Optional. Empty values are ignored.
- Normalized before being sent to OpenAI.
- Limited to 3000 characters.
- Treated as article-specific editorial guidance.
- Must not override fixed editorial rules in `openAiService.js`.
- Must not override the JSON schema, WordPress requirements, factual accuracy, or source rules.
- If the instruction requests a specific mention, angle, or explanation, the prompt tells OpenAI to integrate it naturally into `content_html` where allowed.
- Instructions are not treated as verified facts unless supported by the email input or web research.

## Short article summary (Zusammenfassung)

Both flows generate `summary_points` in the existing OpenAI request, without a separate API call:

- Prefer 2–3 short, factual bullet points; minimum 1, maximum 4.
- Use one point for very short news with a single key fact; four only when there are enough important facts. Do not pad the list.
- Each point contains one short sentence with one key fact. Aim for roughly 8–12 words, with a hard maximum of 100 characters including spaces and punctuation, enforced by the OpenAI schema and local validation.
- Use direct, preferably active language without chained clauses or background details. Shorten by rephrasing, never by cutting off sentences or dropping necessary qualifications, names or figures.
- Summarize only the most important facts from the finished article, including its title and lead. Preserve qualifications such as planned or expected; do not invent facts.
- Use Swiss Standard German, without advertising, repetitions or an introduction.

The application validates the points and safely converts them into an HTML list (`<ul><li>…</li></ul>`) for the ACF **WYSIWYG Editor** field `zusammenfassung`. The full article and lead remain separate. Invalid or missing summaries stop processing before WordPress writes. Both endpoint responses include `created_post.summary_points`.

The default field name already matches `zusammenfassung`; no new Power Automate request fields or mandatory environment variables are needed. To override the name, set `WORDPRESS_ACF_SUMMARY_FIELD_NAME`.

In WordPress, the field group containing `zusammenfassung` must apply to posts and have **Show in REST API** enabled. See [ACF REST API integration](https://www.advancedcustomfields.com/resources/wp-rest-api-integration/). Displaying the saved field on the website is handled by your WordPress template.

After deploying, test each route with an email and inspect the draft's Zusammenfassung field: it should show 1–4 actual bullets of at most 100 characters each and the article should still contain the detailed text. Existing posts are not backfilled.

## Image subject selection

Both flows choose the most fitting subject for the featured image and Midjourney prompts based on the article's main focus, without preferring any subject type. Real estate, construction and location development provide the editorial context. Buildings, architecture, people, activities, interiors, materials, details or other relevant subjects may take centre stage, with freedom to choose the perspective and framing; a building does not have to be visible. The featured image generation instructions preserve this choice.

## Midjourney prompt

Both processing flows generate a dedicated Midjourney prompt in addition to the normal featured image prompt.

Rules for the generated Midjourney prompt:

- The prompt is always written in English.
- The style is realistic.
- The intended image format is 2:1.
- Logos, text, and cartoons are not allowed.
- The prompt always ends exactly with:

```text
--ar 2:1 --q 2 --no logos, text, cartoon
```

The generated value is stored in WordPress through the configured ACF field:

```text
WORDPRESS_ACF_MIDJOURNEY_PROMPT_FIELD_NAME
```

Default field name:

```text
midjourney_prompt_en
```

## Additional ACF fields

Both processing flows also store the following values:

- `zusammenfassung`: the short article summary, formatted as an HTML bullet list.
- `quellen_automate`: web sources used for the rewritten article, formatted as an HTML list. Sources are no longer included in the article content.
- `email_text`: the original email subject and a safe, readable version of its body.
- `ort`: relevant geographic values. Swiss places are stored as cantons, international capitals as capitals, and other international places as countries. Multiple values are separated with `/`.

The field names can be configured with:

```text
WORDPRESS_ACF_SOURCES_FIELD_NAME=quellen_automate
WORDPRESS_ACF_SUMMARY_FIELD_NAME=zusammenfassung
WORDPRESS_ACF_EMAIL_TEXT_FIELD_NAME=email_text
WORDPRESS_ACF_LOCATION_FIELD_NAME=ort
```

Power Automate does not need additional request fields. It must continue to send the complete `subject` and `html_body`; do not use the shortened `bodyPreview` value.

## Power Automate mail flow

Power Automate is responsible for receiving emails from the shared mailbox and sending a JSON request to the Azure Function.

### Trigger

Use:

```text
When a new email arrives in a shared mailbox (V2)
```

Recommended trigger settings:

```json
{
  "hasAttachments": false,
  "includeAttachments": true
}
```

Why:

- `hasAttachments: false` keeps normal emails without attachments working.
- `includeAttachments: true` makes attachment content available to the flow.

### Additional instructions from TXT attachments

The Power Automate flow can read `.txt` attachments and pass their content as `additional_instructions`.

Recommended behaviour:

- Every `.txt` attachment is treated as an optional source of article-specific instructions.
- Other attachment types are ignored.
- Empty TXT files are ignored.
- Multiple TXT files are appended into one instruction string.
- TXT content is decoded in Power Automate before being sent to Azure.
- The Azure Function receives only the final plain text in `additional_instructions`.

Recommended Power Automate structure:

```text
When a new email arrives in a shared mailbox (V2)
↓
Initialize variable: AdditionalInstructions
↓
Apply to each attachment
    ↓
    Condition: file name ends with .txt
        ↓ True
        Compose Decode TXT
        ↓
        Condition: decoded TXT content is not empty
            ↓ True
            Append to string variable: AdditionalInstructions
↓
Compose RequestBody
↓
HTTP
```

### Apply to each

Use this expression as the array input:

```text
coalesce(triggerOutputs()?['body/attachments'], createArray())
```

### TXT file condition

Inside the attachment loop, check whether the current attachment is a TXT file:

```text
endsWith(toLower(coalesce(item()?['name'], item()?['Name'], '')), '.txt')
```

Compare the result with:

```text
true
```

### Decode TXT content

Use a Compose action in the true branch:

```text
trim(base64ToString(coalesce(item()?['contentBytes'], item()?['ContentBytes'], '')))
```

### Ignore empty TXT content

Use a second condition:

```text
not(empty(outputs('Compose_Decode_TXT')))
```

Compare the result with:

```text
true
```

### Append TXT content to variable

Use `Append to string variable` with this value:

```text
concat(outputs('Compose_Decode_TXT'), '\n\n')
```

Do not reference the same variable inside its own append expression. Power Automate does not allow self-references when updating a variable.

### Compose RequestBody

After the attachment loop, build the request body:

```json
{
  "from": "@{triggerOutputs()?['body/from']}",
  "subject": "@{triggerOutputs()?['body/subject']}",
  "text_body": "",
  "html_body": "@{triggerOutputs()?['body/body']}",
  "additional_instructions": "@{variables('AdditionalInstructions')}"
}
```

### HTTP action

Send the composed JSON body to the rewrite endpoint:

```json
{
  "method": "POST",
  "headers": {
    "Content-Type": "application/json"
  },
  "body": "@outputs('Compose_RequestBody')"
}
```

## Local start

1. Start Azurite in the first terminal.

```bash
azurite
```

2. Start the Azure Function in the second terminal.

```bash
func start
```

3. Send a local test request to the rewrite flow.

```bash
curl -X POST "http://localhost:7071/api/process-mail-to-wordpress" \
  -H "Content-Type: application/json" \
  -d "{\"from\":\"newsletter@example.com\",\"subject\":\"Test Mail\",\"text_body\":\"This is a test mail content.\"}"
```

4. Test the rewrite flow with additional instructions.

```bash
curl -X POST "http://localhost:7071/api/process-mail-to-wordpress" \
  -H "Content-Type: application/json" \
  -d "{\"from\":\"newsletter@example.com\",\"subject\":\"Test Mail\",\"text_body\":\"This is a test mail content.\",\"additional_instructions\":\"Explain why this topic is relevant for a Swiss real estate news website.\"}"
```

5. Or test the rewrite flow with a local JSON file.

```bash
curl -X POST "http://localhost:7071/api/process-mail-to-wordpress" \
  -H "Content-Type: application/json" \
  --data-binary "@test-data/real-mail-01.json"
```

6. Test the original-mail flow with a local JSON file.

```bash
curl -X POST "http://localhost:7071/api/process-original-mail-to-wordpress" \
  -H "Content-Type: application/json" \
  --data-binary "@test-data/original-mail-01.json"
```

Keep the Azurite terminal and the Function terminal running while testing.

## Routes

### `processMailToWordPress`

Route:

```text
/api/process-mail-to-wordpress
```

Local URL:

```text
http://localhost:7071/api/process-mail-to-wordpress
```

Azure URL:

```text
https://mail-to-wordpress.azurewebsites.net/api/process-mail-to-wordpress?code=YOUR_FUNCTION_KEY
```

This flow uses the email as a starting point, can perform OpenAI web search, creates a new editorial article, assigns categories and tags, stores lead, best category, and Midjourney prompt in ACF, and can generate a featured image.

### `processOriginalMailToWordPress`

Route:

```text
/api/process-original-mail-to-wordpress
```

Local URL:

```text
http://localhost:7071/api/process-original-mail-to-wordpress
```

Azure URL:

```text
https://mail-to-wordpress.azurewebsites.net/api/process-original-mail-to-wordpress?code=YOUR_FUNCTION_KEY
```

This flow takes the title from the subject and the lead and article text from the required markers described above. OpenAI assigns categories and tags and generates location values, image prompts and a separate short summary; it does not select or return the title or lead.

## Azure deploy

1. Login to Azure.

```bash
az login
```

2. Publish the project from the project folder.

```bash
func azure functionapp publish mail-to-wordpress
```

3. In Azure Portal, open the Function App and add the required environment variables under:

```text
Settings -> Environment variables -> App settings
```

## Environment variables

Custom settings used by this project:

- `OPENAI_API_KEY`
- `OPENAI_MODEL`
- `OPENAI_ORIGINAL_MODEL`
- `ENABLE_OPENAI_WEB_SEARCH`
- `OPENAI_WEB_SEARCH_CONTEXT_SIZE`
- `OPENAI_WEB_SEARCH_BLOCKED_DOMAINS`
- `OPENAI_IMAGE_MODEL`
- `OPENAI_IMAGE_SIZE`
- `OPENAI_IMAGE_QUALITY`
- `OPENAI_IMAGE_OUTPUT_FORMAT`
- `ENABLE_FEATURED_IMAGE_GENERATION`
- `MAIL_ALLOWED_SENDERS`
- `WORDPRESS_BASE_URL`
- `WORDPRESS_USERNAME`
- `WORDPRESS_APPLICATION_PASSWORD`
- `WORDPRESS_DEFAULT_STATUS`
- `WORDPRESS_DEFAULT_CATEGORY_IDS`
- `WORDPRESS_ACF_LEAD_FIELD_NAME`
- `WORDPRESS_ACF_SUMMARY_FIELD_NAME`
- `WORDPRESS_ACF_BEST_CATEGORY_FIELD_NAME`
- `WORDPRESS_ACF_MIDJOURNEY_PROMPT_FIELD_NAME`
- `WORDPRESS_ACF_SOURCES_FIELD_NAME`
- `WORDPRESS_ACF_EMAIL_TEXT_FIELD_NAME`
- `WORDPRESS_ACF_LOCATION_FIELD_NAME`

Do not replace Azure-managed settings like:

- `APPLICATIONINSIGHTS_CONNECTION_STRING`
- `AzureWebJobsStorage`
- `DEPLOYMENT_STORAGE_CONNECTION_STRING`

### `OPENAI_API_KEY`

OpenAI API key used for text processing and optional image generation.

### `OPENAI_MODEL`

Model used by the rewrite flow.

Used by:

```text
processMailToWordPress
```

This flow can use web search and creates a newly written editorial article.

Example:

```text
OPENAI_MODEL=gpt-5.5
```

### `OPENAI_ORIGINAL_MODEL`

Model used by the original-mail flow.

Used by:

```text
processOriginalMailToWordPress
```

This can be a cheaper model because the article is not rewritten and web search is not used in this flow. If this variable is not set, the code can fall back to `OPENAI_MODEL`.

Example:

```text
OPENAI_ORIGINAL_MODEL=gpt-5.4-mini
```

### `ENABLE_OPENAI_WEB_SEARCH`

Controls whether OpenAI web search is enabled for the rewrite flow.

Recommended value:

```text
true
```

Used by:

```text
processMailToWordPress
```

The original-mail flow does not use web search.

### `OPENAI_WEB_SEARCH_CONTEXT_SIZE`

Controls how much web context is used by OpenAI web search.

Supported values:

```text
low
medium
high
```

Recommended default:

```text
medium
```

### `OPENAI_WEB_SEARCH_BLOCKED_DOMAINS`

Comma-separated list of domains that should be excluded from OpenAI web search.

Example:

```text
wikipedia.org,reddit.com,quora.com
```

### `OPENAI_IMAGE_MODEL`

Model used for featured image generation.

Example:

```text
gpt-image-1.5
```

### `OPENAI_IMAGE_SIZE`

Image size used for generated featured images.

Example:

```text
1536x1024
```

### `OPENAI_IMAGE_QUALITY`

Image quality used for generated featured images.

Example:

```text
high
```

### `OPENAI_IMAGE_OUTPUT_FORMAT`

Image output format.

Example:

```text
jpeg
```

### `ENABLE_FEATURED_IMAGE_GENERATION`

Controls whether featured images are generated.

Example:

```text
true
```

If disabled, the WordPress post is created without a generated featured image.

### `MAIL_ALLOWED_SENDERS`

Comma-separated list of allowed sender email addresses.

Example:

```text
newsletter@example.com
```

If empty, all senders are accepted.

### `WORDPRESS_BASE_URL`

Base URL of the WordPress installation.

Example:

```text
https://example.com
```

### `WORDPRESS_USERNAME`

WordPress username used for the REST API.

### `WORDPRESS_APPLICATION_PASSWORD`

WordPress application password used for the REST API.

Spaces are removed by the application.

### `WORDPRESS_DEFAULT_STATUS`

Default WordPress post status.

Example:

```text
draft
```

### `WORDPRESS_DEFAULT_CATEGORY_IDS`

Fallback WordPress category IDs.

Example:

```text
12,34,56
```

### `WORDPRESS_ACF_LEAD_FIELD_NAME`

ACF field name used for the lead text.

Default:

```text
lead
```

### `WORDPRESS_ACF_SUMMARY_FIELD_NAME`

ACF WYSIWYG field for the generated HTML bullet summary. Default: `zusammenfassung`.

### `WORDPRESS_ACF_BEST_CATEGORY_FIELD_NAME`

ACF field name used for the best matching category key selected by OpenAI.

Default:

```text
best_cat
```

### `WORDPRESS_ACF_MIDJOURNEY_PROMPT_FIELD_NAME`

ACF field name used for the generated Midjourney prompt.

Default:

```text
midjourney_prompt_en
```

The prompt is generated in English, uses a realistic style, is intended for a 2:1 image format, and always ends with:

```text
--ar 2:1 --q 2 --no logos, text, cartoon
```

### `WORDPRESS_ACF_SOURCES_FIELD_NAME`

ACF field for the separately formatted source list. Default: `quellen_automate`.

### `WORDPRESS_ACF_EMAIL_TEXT_FIELD_NAME`

ACF field for the original subject and email body. Default: `email_text`.

### `WORDPRESS_ACF_LOCATION_FIELD_NAME`

ACF field for the normalized geographic value. Default: `ort`.

## Azure test

1. In Azure Portal, open the Function App URL:

```text
Function App -> Functions -> processMailToWordPress -> Get function URL
```

or:

```text
Function App -> Functions -> processOriginalMailToWordPress -> Get function URL
```

2. Use the URL with the default function key.

3. Test the deployed rewrite flow.

```bash
curl -X POST "https://mail-to-wordpress.azurewebsites.net/api/process-mail-to-wordpress?code=YOUR_FUNCTION_KEY" \
  -H "Content-Type: application/json" \
  --data-binary "@test-data/real-mail-01.json"
```

4. Test the deployed rewrite flow with additional instructions.

```bash
curl -X POST "https://mail-to-wordpress.azurewebsites.net/api/process-mail-to-wordpress?code=YOUR_FUNCTION_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"from\":\"newsletter@example.com\",\"subject\":\"Test Mail\",\"text_body\":\"This is a test mail content.\",\"additional_instructions\":\"Mention the relevance for xxx in the article.\"}"
```

5. Test the deployed original-mail flow.

```bash
curl -X POST "https://mail-to-wordpress.azurewebsites.net/api/process-original-mail-to-wordpress?code=YOUR_FUNCTION_KEY" \
  -H "Content-Type: application/json" \
  --data-binary "@test-data/original-mail-01.json"
```

## Testing checklist

Run `npm test` (or `npm.cmd test` in PowerShell if script execution is disabled) for original-mail marker validation, HTML/plain-text formatting and mocked endpoint-to-OpenAI-to-WordPress integration tests, including optional image generation and a rewrite request regression check. These tests do not call live APIs or create posts.

### Without TXT attachment

Expected result:

- Power Automate sends an empty `additional_instructions` value.
- Azure Function processes the mail normally.
- WordPress draft is created as before.

### With TXT attachment

Expected result:

- Power Automate decodes the TXT file.
- Request body contains readable text in `additional_instructions`.
- The rewrite flow passes the instructions to OpenAI.
- The article reflects the allowed instructions in `content_html`.
- The Midjourney prompt is generated and stored in the configured WordPress ACF field.
- Fixed editorial rules still take priority.

### Edge cases

Check:

- Empty TXT file.
- Multiple TXT files.
- Non-TXT attachments.
- Very long TXT content.
- Conflicting or promotional instructions.
- Mail without attachments.
- Mail with attachments but without TXT file.

## Notes

- Function App name in Azure: `mail-to-wordpress`
- Rewrite route: `/api/process-mail-to-wordpress`
- Original-mail route: `/api/process-original-mail-to-wordpress`
- `test-data/` is ignored by Git for local test files
- `OPENAI_MODEL` is used for the rewrite flow
- `OPENAI_ORIGINAL_MODEL` is used for the original-mail flow
- OpenAI web search is only used by the rewrite flow
- Featured image generation can be enabled with `ENABLE_FEATURED_IMAGE_GENERATION=true`
- Midjourney prompts are generated for both processing flows and stored in ACF
- Additional instructions are optional and currently only used by the rewrite flow
- TXT attachment parsing happens in Power Automate, not inside the Azure Function
