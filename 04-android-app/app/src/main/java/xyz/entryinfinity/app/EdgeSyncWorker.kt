package xyz.entryinfinity.app

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * 端侧知识块的定时同步（2026-12-11）。
 *
 * 之前只有桌面上那个「同步 ›」能拉块，用户不点就永远停在空库。
 * 这里用 WorkManager 挂一个每日任务：只在非计费网络、电量不低时跑，
 * 断网或失败自动退避重试，不占前台、不需要用户记着。
 */
class EdgeSyncWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {

    override fun doWork(): Result {
        // Worker 可能在 Service 之外被拉起，先补一次运行时绑定
        runCatching { EdgeRuntime.attach(applicationContext) }
        val index = EdgeRuntime.index ?: return Result.retry()
        val ok = runCatching { index.syncFromManifest() }.getOrDefault(false)
        return if (ok) Result.success() else Result.retry()
    }

    companion object {
        private const val UNIQUE = "ei-edge-know-sync"

        /** 幂等：重复调用不会叠加任务。 */
        fun schedule(ctx: Context) {
            val request = PeriodicWorkRequestBuilder<EdgeSyncWorker>(24, TimeUnit.HOURS)
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.UNMETERED)
                        .setRequiresBatteryNotLow(true)
                        .build()
                )
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.MINUTES)
                .build()
            WorkManager.getInstance(ctx)
                .enqueueUniquePeriodicWork(UNIQUE, ExistingPeriodicWorkPolicy.KEEP, request)
        }
    }
}