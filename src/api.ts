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
  signal?: AbortSignal,
): Promise<T> {
  let response: Response
  try {
    const timeout = AbortSignal.timeout(12000)
    const binary = body instanceof Blob
    response = await fetch(path, {
      method,
      headers: body !== undefined && !binary ? { 'Content-Type': 'application/json' } : undefined,
      body: binary ? body : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch {
    throw new ApiError(0, 'Нет связи с сервером. Проверьте подключение.')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data)
    throw new ApiError(response.status, data?.error || 'Сервер временно недоступен')
  return data as T
}
