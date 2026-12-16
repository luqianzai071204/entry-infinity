package xyz.entryinfinity.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.SurfaceTexture
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.util.TypedValue
import android.view.Gravity
import android.view.TextureView
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.TotalCaptureResult
import android.media.Image
import android.media.ImageReader
import android.util.Size
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 极简扫码页：Camera2 预览 + YUV 平面直接喂 ZXing。
 * 不引第三方扫码 SDK，也不弹系统相机，扫码结果通过 Intent extra "text" 返回。
 */
class ScanActivity : Activity() {

    companion object {
        const val EXTRA_TEXT = "text"
        private const val REQ_CAMERA = 91
    }

    private lateinit var texture: TextureView
    private lateinit var hint: TextView
    private var camera: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var reader: ImageReader? = null
    private var cameraId: String? = null
    private val decoding = AtomicBoolean(false)
    private val zxing = MultiFormatReader()
    private lateinit var worker: HandlerThread
    private lateinit var workerHandler: Handler
    private var finished = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(Color.BLACK))
        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        texture = TextureView(this)
        root.addView(texture, FrameLayout.LayoutParams(-1, -1))
        hint = TextView(this).apply {
            text = "对准另一台设备上的配对二维码"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            gravity = Gravity.CENTER
            setShadowLayer(6f, 0f, 2f, Color.BLACK)
            setPadding(24, 24, 24, 48)
        }
        root.addView(hint, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        val close = TextView(this).apply {
            text = "✕"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 26f)
            gravity = Gravity.CENTER
            setPadding(24, 24, 24, 24)
            setOnClickListener { finish() }
        }
        root.addView(close, FrameLayout.LayoutParams(dp(64), dp(64), Gravity.TOP or Gravity.END))
        setContentView(root)

        worker = HandlerThread("ei-scan").apply { start() }
        workerHandler = Handler(worker.looper)
        val hints = HashMap<DecodeHintType, Any>()
        hints[DecodeHintType.POSSIBLE_FORMATS] = listOf(BarcodeFormat.QR_CODE)
        hints[DecodeHintType.TRY_HARDER] = true
        zxing.setHints(hints)

        texture.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) = openCamera()
            override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) {}
            override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean = true
            override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
        }

        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.CAMERA), REQ_CAMERA)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_CAMERA && grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            if (texture.isAvailable) openCamera() else texture.post { openCamera() }
        } else {
            Toast.makeText(this, "需要相机权限才能扫码", Toast.LENGTH_LONG).show()
            finish()
        }
    }

    private fun openCamera() {
        if (camera != null || isFinishing) return
        val manager = getSystemService(CAMERA_SERVICE) as CameraManager
        val id = runCatching {
            manager.cameraIdList.firstOrNull { cid ->
                manager.getCameraCharacteristics(cid)
                    .get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
            } ?: manager.cameraIdList.first()
        }.getOrNull() ?: run { toast("没有可用相机"); return }
        cameraId = id
        val chars = manager.getCameraCharacteristics(id)
        val map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
        val sizes = map?.getOutputSizes(ImageFormatHolder.YUV) ?: emptyArray()
        val size: Size = sizes.filter { it.width <= 1280 && it.height <= 960 }
            .maxByOrNull { it.width * it.height }
            ?: sizes.minByOrNull { it.width * it.height }
            ?: Size(640, 480)
        reader = ImageReader.newInstance(size.width, size.height, ImageFormatHolder.YUV, 2).apply {
            setOnImageAvailableListener({ r -> onFrame(r) }, workerHandler)
        }
        @Suppress("MissingPermission")
        runCatching {
            manager.openCamera(id, object : CameraDevice.StateCallback() {
                override fun onOpened(device: CameraDevice) {
                    camera = device
                    startPreview(device)
                }

                override fun onDisconnected(device: CameraDevice) {
                    device.close()
                    camera = null
                }

                override fun onError(device: CameraDevice, error: Int) {
                    device.close()
                    camera = null
                    toast("相机打开失败：$error")
                }
            }, Handler(mainLooper))
        }.onFailure { toast("相机不可用：${it.message}"); finish() }
    }

    private fun startPreview(device: CameraDevice) {
        val st = texture.surfaceTexture ?: return
        val surface = SurfaceTextureHolder.surface(st)
        val target = reader?.surface ?: return
        runCatching {
            device.createCaptureSession(listOf(surface, target), object : CameraCaptureSession.StateCallback() {
                override fun onConfigured(s: CameraCaptureSession) {
                    session = s
                    val req = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW)
                    req.addTarget(surface)
                    req.addTarget(target)
                    req.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                    req.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                    runCatching {
                        s.setRepeatingRequest(req.build(), object : CameraCaptureSession.CaptureCallback() {
                            override fun onCaptureCompleted(
                                s: CameraCaptureSession, r: CaptureRequest, result: TotalCaptureResult
                            ) {}
                        }, workerHandler)
                    }
                }

                override fun onConfigureFailed(s: CameraCaptureSession) {
                    toast("预览配置失败")
                }
            }, workerHandler)
        }.onFailure { toast("无法建立预览：${it.message}") }
    }

    private fun onFrame(r: ImageReader) {
        val image = runCatching { r.acquireLatestImage() }.getOrNull() ?: return
        try {
            if (finished || !decoding.compareAndSet(false, true)) return
            val w = image.width
            val h = image.height
            val plane = image.planes[0]
            val buffer = plane.buffer
            val rowStride = plane.rowStride
            val pixelStride = plane.pixelStride
            val data = ByteArray(w * h)
            if (pixelStride == 1) {
                buffer.rewind()
                buffer.get(data, 0, minOf(buffer.remaining(), w * h))
            } else {
                val row = ByteArray(rowStride)
                for (y in 0 until h) {
                    val offset = y * rowStride
                    if (offset + rowStride > buffer.limit()) break
                    buffer.position(offset)
                    buffer.get(row, 0, rowStride)
                    for (x in 0 until w) {
                        val idx = x * pixelStride
                        if (idx < row.size) data[y * w + x] = row[idx]
                    }
                }
            }
            val source = PlanarYUVLuminanceSource(data, w, h, 0, 0, w, h, false)
            val bitmap = BinaryBitmap(HybridBinarizer(source))
            val result = runCatching { zxing.decodeWithState(bitmap) }.getOrNull()
            zxing.reset()
            if (result != null && result.text.isNotBlank()) {
                finished = true
                runOnUiThread {
                    setResult(RESULT_OK, Intent().putExtra(EXTRA_TEXT, result.text))
                    finish()
                }
            }
        } finally {
            decoding.set(false)
            runCatching { image.close() }
        }
    }

    override fun onPause() {
        super.onPause()
        stopCamera()
    }

    private fun stopCamera() {
        runCatching { session?.close() }
        session = null
        runCatching { camera?.close() }
        camera = null
        runCatching { reader?.close() }
        reader = null
    }

    override fun onDestroy() {
        stopCamera()
        worker.quitSafely()
        super.onDestroy()
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()

    private fun dp(v: Int) = (v * resources.displayMetrics.density + 0.5f).toInt()
}

/**
 * 小包装，避免在 Kotlin 里反复写常量类名。
 */
private object ImageFormatHolder {
    val YUV: Int get() = android.graphics.ImageFormat.YUV_420_888
}

private object SurfaceTextureHolder {
    fun surface(st: SurfaceTexture) = android.view.Surface(st)
}
