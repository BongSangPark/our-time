import {createHash} from 'node:crypto';

export function motionError(status, message, retryable = false) {
  return Object.assign(new Error(message), {status, retryable});
}

function quota(input, fallback, max) {
  const parsed = Number(input);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
}

export function createMotionJobs({
  provider, execute, download = async result => result, clock = Date.now,
  accountDailyLimit, dailyLimit, parallelLimit, resultTTL = 60 * 60_000
}) {
  const jobs = new Map();
  const dailyByOwner = new Map();
  const activeOwners = new Set();
  let spendDay, dailyCount = 0, activeDownloads = 0;
  const maxAccountDaily = quota(accountDailyLimit, 60, 600);
  const maxDaily = quota(dailyLimit, 100, 2000);
  const maxActive = quota(parallelLimit, 2, 10);
  const jobKey = (owner, id) => JSON.stringify([owner, id]);
  const describe = job => ({
    jobId:job.id, status:job.status,
    ...(job.status === 'failed' ? {statusCode:job.statusCode, message:job.message} : {})
  });

  function lookupJob(key, now = clock()) {
    const job = jobs.get(key);
    if (!job || job.expires > now) return job;
    jobs.delete(key);
  }

  async function run(job, lookup, owner, image) {
    try {
      job.result = await execute(image);
      job.status = 'ready';
    } catch (failure) {
      job.status = 'failed';
      job.statusCode = failure?.status ?? 502;
      job.message = failure?.status ? failure.message : `${provider}에서 영상을 만들지 못했어요.`;
    } finally {
      activeOwners.delete(owner);
      job.expires = clock() + resultTTL;
      setTimeout(() => lookupJob(lookup), resultTTL).unref();
    }
  }

  function start(owner, id, type, bytes, {width, height} = {}) {
    const now = clock();
    const lookup = jobKey(owner, id);
    const digest = createHash('sha256').update(JSON.stringify([type, width, height])).update(bytes).digest('hex');
    const previous = lookupJob(lookup, now);
    if (previous) {
      if (digest !== previous.digest) throw motionError(409, '같은 영상 요청 번호에 다른 사진을 사용할 수 없어요.');
      return describe(previous);
    }
    const today = new Date(now).toISOString().slice(0, 10);
    if (spendDay !== today) {
      spendDay = today;
      dailyCount = 0;
      dailyByOwner.clear();
    }
    const used = dailyByOwner.get(owner) ?? 0;
    if (used >= maxAccountDaily || dailyCount >= maxDaily) {
      throw motionError(429, `오늘 ${provider} 영상 생성 한도에 도달했어요.`);
    }
    if (activeOwners.has(owner) || activeOwners.size >= maxActive) {
      throw motionError(429, `진행 중인 ${provider} 영상 작업이 끝난 뒤 다시 시도해 주세요.`);
    }
    dailyByOwner.set(owner, used + 1);
    dailyCount++;
    activeOwners.add(owner);
    const job = {id, digest, status:'pending', expires:Infinity};
    jobs.set(lookup, job);
    void run(job, lookup, owner, {type, bytes, width, height});
    return describe(job);
  }

  function findJob(owner, id) {
    const job = lookupJob(jobKey(owner, id));
    if (!job) throw motionError(404, `${provider} 영상 작업을 찾을 수 없어요.`);
    return job;
  }

  async function video(owner, id) {
    const job = findJob(owner, id);
    if (job.status !== 'ready') throw motionError(409, `${provider} 영상이 아직 준비되지 않았어요.`);
    if (job.download) return job.download;
    if (activeDownloads >= maxActive * 2) {
      throw motionError(429, `${provider} 영상을 불러오는 중이에요. 잠시 후 다시 시도해 주세요.`);
    }
    activeDownloads++;
    try {
      job.download = download(job.result);
      return await job.download;
    } finally {
      activeDownloads--;
      delete job.download;
    }
  }

  return {start, status:(owner, id) => describe(findJob(owner, id)), video};
}
