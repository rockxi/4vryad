export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}
export async function request<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    })
  } catch {
    throw new ApiError(0, 'Нет связи с сервером. Проверьте подключение.')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data)
    throw new ApiError(response.status, data?.error || 'Сервер временно недоступен')
  return data as T
}
