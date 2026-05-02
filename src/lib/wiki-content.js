function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function pickPrimaryWikiContent(item) {
  const candidates = [item?.transcript, item?.articleContent]

  for (const candidate of candidates) {
    const normalized = normalizeText(candidate)

    if (normalized) {
      return normalized
    }
  }

  return ''
}

export function hasPrimaryWikiContent(item) {
  return pickPrimaryWikiContent(item).length > 0
}

export function pickWikiContent(item) {
  const primaryContent = pickPrimaryWikiContent(item)

  if (primaryContent) {
    return primaryContent
  }

  return normalizeText(item?.snippet)
}

export function truncateWikiContent(content, maxChars) {
  if (!Number.isInteger(maxChars) || maxChars <= 0) {
    return {
      content,
      wasTruncated: false,
    }
  }

  if (content.length <= maxChars) {
    return {
      content,
      wasTruncated: false,
    }
  }

  return {
    content: content.slice(0, maxChars),
    wasTruncated: true,
  }
}
