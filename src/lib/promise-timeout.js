export async function withTimeout(run, { timeoutMs, onTimeout }) {
  if (!timeoutMs || timeoutMs <= 0) {
    return run()
  }

  let timer = null

  try {
    return await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(onTimeout()), timeoutMs)
      }),
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}
