package app.timelog.lite;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Sends logs made without a connection, once there is one. */
public class SendJob extends JobService {
    @Override public boolean onStartJob(JobParameters p) { Core.BG.execute(() -> jobFinished(p, !Core.send(this))); return true; }
    @Override public boolean onStopJob(JobParameters p) { return true; }
}
