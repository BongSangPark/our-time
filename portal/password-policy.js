export const minPasswordLength = 8;
export const maxPasswordLength = 128;
export const passwordLengthMessage = `비밀번호는 ${minPasswordLength}~${maxPasswordLength}자로 입력해 주세요.`;

export function validNewPassword(value) {
  return typeof value === 'string' && value.length <= maxPasswordLength &&
    value.trim().length > 0 && Array.from(value).length >= minPasswordLength;
}
