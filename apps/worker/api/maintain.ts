import { runScheduledMaintenance } from '@hermit/api/maintain';
import { handleSchedule } from '@vercel/schedules';

export const POST = handleSchedule(async () => {
  await runScheduledMaintenance();
});
