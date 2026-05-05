export function getArtifactTitle(file) {
  const explicitTitle = String(file?.title ?? '').trim()

  if (explicitTitle) {
    return explicitTitle
  }

  const rawName = String(file?.name ?? '').split('/').pop() || ''
  return rawName.replace(/\.md$/i, '').trim() || '未命名证据'
}

export function collectArtifactGroups(platforms) {
  return (Array.isArray(platforms) ? platforms : [])
    .map((platform) => {
      const platformName = platform?.platform || 'unknown'
      const files = (Array.isArray(platform?.files) ? platform.files : [])
        .filter((file) => file?.fileType === 'markdown' && file?.url)
        .map((file) => ({
          ...file,
          platform: platformName,
          title: getArtifactTitle(file),
        }))

      return {
        platform: platformName,
        files,
      }
    })
    .filter((platform) => platform.files.length > 0)
}

export function parseArtifactMarkdown(markdown, fallbackTitle) {
  const normalizedMarkdown = String(markdown ?? '').replace(/\r\n/g, '\n')
  const lines = normalizedMarkdown.split('\n')
  const titleLine = lines.find((line) => /^#\s+/.test(line))
  const contentHeadingIndex = lines.findIndex((line) => /^##\s*内容\s*$/.test(line.trim()))
  const metadataLines = contentHeadingIndex >= 0 ? lines.slice(0, contentHeadingIndex) : lines
  const metadata = {}

  for (const line of metadataLines) {
    const match = line.match(/^- ([^:：]+)[:：]\s*(.*)$/)

    if (match) {
      metadata[match[1].trim()] = match[2].trim()
    }
  }

  const body =
    contentHeadingIndex >= 0
      ? lines.slice(contentHeadingIndex + 1).join('\n').trim()
      : normalizedMarkdown.trim()

  return {
    title: titleLine?.replace(/^#\s+/, '').trim() || fallbackTitle || '未命名证据',
    metadata,
    body,
    raw: normalizedMarkdown,
  }
}

export function getArtifactSourceUrl(detail) {
  const url = String(detail?.metadata?.URL ?? detail?.metadata?.url ?? '').trim()
  return url === '未知' ? '' : url
}
