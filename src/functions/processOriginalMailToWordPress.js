const { app } = require('@azure/functions');

const {
    openAiApiKey,
    wordpressBaseUrl,
    wordpressUsername,
    wordpressApplicationPassword,
    mailAllowedSenders,
    enableFeaturedImageGeneration
} = require('../config/environment');

const {
    normalizeEmailAddress
} = require('../utils/textUtils');
const { parseOriginalMail } = require('../utils/originalMailUtils');

const {
    prepareOriginalMailWithOpenAi,
    generateFeaturedImageWithOpenAi
} = require('../services/openAiService');

const {
    createWordPressDraft
} = require('../services/wordpressService');

const {
    createExecutionLogger,
    runLoggedStep,
    getSafeMailDetails
} = require('../utils/logger');

app.http('processOriginalMailToWordPress', {
    methods: ['GET', 'POST'],
    authLevel: 'function',
    route: 'process-original-mail-to-wordpress',
    handler: async (request, context) => {
        const logger = createExecutionLogger({
            context,
            functionName: 'processOriginalMailToWordPress',
            request
        });

        const requestMethod = String(request.method || 'GET').toUpperCase();

        if (requestMethod === 'GET') {
            return {
            status: 200,
            jsonBody: {
                success: true,
                message: 'Die Original-Mail Azure Function läuft.',
                time: new Date().toISOString()
            }
            };
        }

        try {
            await runLoggedStep(
            'validate_environment',
            logger,
            () => validateEnvironmentVariables()
            );

            const requestBody = await runLoggedStep(
            'read_request_body',
            logger,
            () => request.json()
            );

            await runLoggedStep(
            'validate_request_body',
            logger,
            () => validateRequestBody(requestBody),
            {
                has_text_body: Boolean(requestBody?.text_body),
                has_html_body: Boolean(requestBody?.html_body),
                subject_length: String(requestBody?.subject || '').length
            }
            );

            const senderEmailAddress = normalizeEmailAddress(requestBody.from);

            if (!isAllowedSender(senderEmailAddress)) {
            logger.warn('sender_not_allowed', {
                step: 'check_allowed_sender',
                sender_domain: String(senderEmailAddress || '').split('@')[1] || ''
            });

            return {
                status: 202,
                jsonBody: {
                success: true,
                message: 'Absender ist nicht freigegeben.',
                created_post: null,
                skipped_reason: 'sender_not_allowed',
                correlation_id: logger.correlationId
                }
            };
            }

            const originalArticle = await runLoggedStep(
            'parse_original_mail',
            logger,
            () => parseOriginalMail(requestBody),
            getSafeMailDetails(requestBody, senderEmailAddress)
            );

            const originalPost = await runLoggedStep(
            'openai_prepare_original_mail',
            logger,
            () => prepareOriginalMailWithOpenAi({
                from: senderEmailAddress,
                originalArticle
            }),
            getSafeMailDetails(requestBody, senderEmailAddress, originalArticle.content_text)
            );

            if (enableFeaturedImageGeneration) {
            originalPost.generated_featured_image = await runLoggedStep(
                'openai_generate_featured_image',
                logger,
                () => generateFeaturedImageWithOpenAi(originalPost),
                {
                post_title_length: String(originalPost.title || '').length
                }
            );
            }

            const createdWordPressPost = await runLoggedStep(
            'wordpress_create_draft',
            logger,
            () => createWordPressDraft(originalPost, {
                subject: String(requestBody.subject || ''),
                htmlBody: String(requestBody.html_body || ''),
                textBody: String(requestBody.text_body || '')
            }),
            {
                post_title_length: String(originalPost.title || '').length,
                category_count: Array.isArray(originalPost.category_ids) ? originalPost.category_ids.length : 0,
                tag_count: Array.isArray(originalPost.tag_names) ? originalPost.tag_names.length : 0,
                has_featured_image: Boolean(originalPost.generated_featured_image)
            }
            );

            return {
            status: 200,
            jsonBody: {
                success: true,
                message: 'WordPress-Entwurf aus Original-Mail wurde erstellt.',
                correlation_id: logger.correlationId,
                created_post: {
                    wordpress_post_id: createdWordPressPost.id,
                    wordpress_status: createdWordPressPost.status,
                    wordpress_slug: createdWordPressPost.slug,
                    wordpress_link: createdWordPressPost.link || null,
                    wordpress_title: createdWordPressPost.title?.rendered || originalPost.title,
                    lead_value: originalPost.lead,
                    summary_points: originalPost.summary_points,
                    original_content_used: true,
                    assigned_category_ids: originalPost.category_ids || [],
                    assigned_category_titles: originalPost.selected_category_titles || [],
                    assigned_tag_ids: createdWordPressPost.assigned_tag_ids || [],
                    assigned_tag_names: originalPost.tag_names || [],
                    assigned_thematic_keyword_names: originalPost.thematic_keyword_names || [],
                    featured_image_media_id: createdWordPressPost.featured_image_media_id || null,
                    featured_image_url: createdWordPressPost.featured_image_url || null,
                    featured_image_prompt_en: originalPost.featured_image_prompt_en || null,
                    midjourney_prompt_en: originalPost.midjourney_prompt_en || null
                }
            }
            };
        } catch (error) {
            if (!error.alreadyLogged) {
            logger.error('request_failed', error, {
                step: error.failedStepName || 'unknown'
            });
            }

            return {
            status: error.statusCode === 400 ? 400 : 500,
            jsonBody: {
                success: false,
                message: error.message || 'Unbekannter Fehler.',
                failed_step: error.failedStepName || 'unknown',
                correlation_id: logger.correlationId
            }
            };
        }
    }
});

function validateEnvironmentVariables() {
    const missingEnvironmentVariables = [];

    if (!openAiApiKey) missingEnvironmentVariables.push('OPENAI_API_KEY');
    if (!wordpressBaseUrl) missingEnvironmentVariables.push('WORDPRESS_BASE_URL');
    if (!wordpressUsername) missingEnvironmentVariables.push('WORDPRESS_USERNAME');
    if (!wordpressApplicationPassword) missingEnvironmentVariables.push('WORDPRESS_APPLICATION_PASSWORD');

    if (missingEnvironmentVariables.length > 0) {
        throw new Error(`Fehlende Umgebungsvariablen: ${missingEnvironmentVariables.join(', ')}`);
    }
}

function validateRequestBody(requestBody) {
    if (!requestBody || typeof requestBody !== 'object') {
        throw new Error('Request Body fehlt oder ist ungültig.');
    }

    if (!requestBody.subject) {
        throw new Error('subject fehlt im Request Body.');
    }

    if (!requestBody.html_body && !requestBody.text_body) {
        throw new Error('Es muss html_body oder text_body vorhanden sein.');
    }
}

function isAllowedSender(senderEmailAddress) {
    if (mailAllowedSenders.length === 0) {
        return true;
    }

    return mailAllowedSenders.includes(String(senderEmailAddress || '').toLowerCase());
}
