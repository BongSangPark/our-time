export const MAX_PHOTO_QUESTIONS = 10;

export function photoQuestions(photo) {
  if (Array.isArray(photo.quizzes)) return photo.quizzes;
  const { question = '', answer = '' } = photo;
  const wrong = Array.isArray(photo.wrong) ? photo.wrong : [];
  return question || answer || wrong.length ? [{ question, answer, wrong }] : [];
}
