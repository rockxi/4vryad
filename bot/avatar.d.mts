export function fetchAvatar(token: string, telegramId: string): Promise<Buffer | null>
export function validTelegramId(telegramId: string): boolean
export const maxPhotoBytes: number
