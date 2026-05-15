export class JsonModeOutputParseError extends Error {
  constructor(message, cause) {
    super(message)
    this.name = 'JsonModeOutputParseError'
    this.cause = cause
  }
}

export function isJsonModeOutputParseError(error) {
  return error instanceof JsonModeOutputParseError
}

function isObject(value) {
  return typeof value === 'object' && value !== null
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function isStructuredOutputEnvelope(value) {
  return isObject(value) && (hasOwn(value, 'raw') || hasOwn(value, 'parsed'))
}

function isMessageLike(value) {
  return (
    isObject(value) &&
    (typeof value.text === 'string' ||
      hasOwn(value, 'content') ||
      hasOwn(value, 'contentBlocks') ||
      typeof value.getType === 'function' ||
      typeof value._getType === 'function')
  )
}

function extractTextBlock(block) {
  if (typeof block === 'string') {
    return block
  }

  if (!isObject(block)) {
    return ''
  }

  if (typeof block.text === 'string') {
    return block.text
  }

  return ''
}

function extractMessageText(message) {
  if (typeof message === 'string') {
    return message
  }

  if (!isObject(message)) {
    return ''
  }

  if (typeof message.text === 'string' && message.text.trim()) {
    return message.text
  }

  if (typeof message.content === 'string') {
    return message.content
  }

  const blocks = Array.isArray(message.contentBlocks)
    ? message.contentBlocks
    : Array.isArray(message.content)
      ? message.content
      : Array.isArray(message)
        ? message
        : []

  return blocks.map(extractTextBlock).join('')
}

function stripJsonCodeFence(text) {
  const trimmedText = text.trim()
  const fencedJson = trimmedText.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/)

  return (fencedJson?.[1] ?? trimmedText).trim()
}

function parseJsonText(text) {
  const payload = stripJsonCodeFence(text)

  if (!payload) {
    throw new JsonModeOutputParseError('jsonMode response did not contain JSON text')
  }

  try {
    return JSON.parse(payload)
  } catch (error) {
    throw new JsonModeOutputParseError('Failed to parse jsonMode response text', error)
  }
}

function pickParsedPayload(response) {
  if (!isObject(response)) {
    return undefined
  }

  if (response.parsed !== undefined && response.parsed !== null) {
    return response.parsed
  }

  if (
    response.raw?.additional_kwargs?.parsed !== undefined &&
    response.raw.additional_kwargs.parsed !== null
  ) {
    return response.raw.additional_kwargs.parsed
  }

  if (
    response.additional_kwargs?.parsed !== undefined &&
    response.additional_kwargs.parsed !== null
  ) {
    return response.additional_kwargs.parsed
  }

  return undefined
}

export function parseJsonModeOutput(response, schema) {
  const parsedPayload = pickParsedPayload(response)

  if (parsedPayload !== undefined) {
    return schema ? schema.parse(parsedPayload) : parsedPayload
  }

  if (isStructuredOutputEnvelope(response)) {
    const parsedResponse = parseJsonText(extractMessageText(response.raw))

    return schema ? schema.parse(parsedResponse) : parsedResponse
  }

  if (isMessageLike(response) || typeof response === 'string') {
    const parsedResponse = parseJsonText(extractMessageText(response))

    return schema ? schema.parse(parsedResponse) : parsedResponse
  }

  return schema ? schema.parse(response) : response
}
