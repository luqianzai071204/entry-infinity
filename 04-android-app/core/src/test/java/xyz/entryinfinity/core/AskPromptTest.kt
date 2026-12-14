package xyz.entryinfinity.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 端侧提示词的预算与引用判定。
 *
 * 这层原来一条测试都没有，于是「资料太长会把问题截掉」这种错只能靠真机跑 20 秒
 * 一轮自检才发现。这里把几条关键不变量钉住。
 */
class AskPromptTest {

    private fun longDoc(idx: Int, title: String, filler: String, answer: String): AskPrompt.Doc =
        AskPrompt.Doc(idx, title, filler.repeat(30) + answer + filler.repeat(30))

    @Test
    fun `问题永远不会被预算截掉`() {
        val docs = (1..3).map { longDoc(it, "文档$it", "这是无关的正文段落用来占位。", "答案在这里。") }
        val prompt = AskPrompt.build("计算机学院转专业面向哪个年级", docs, 2048, 300, "chatml")
        assertTrue(prompt.contains("计算机学院转专业面向哪个年级"))
        assertTrue(prompt.trimEnd().endsWith("assistant"))
        assertTrue(prompt.contains("答案："))
    }

    @Test
    fun `按命中窗口裁剪而不是无脑取开头`() {
        val answer = "组长：文中华、刘家宝。"
        val doc = AskPrompt.Doc(1, "计算机学院转专业工作方案", "开头是套话。".repeat(80) + answer + "结尾也是套话。".repeat(80))
        val kept = AskPrompt.trimToQuestion("转专业工作小组组长是谁", listOf(doc), 600)
        assertEquals(1, kept.size)
        assertTrue(kept[0].body.contains("文中华"))
        assertTrue(kept[0].body.length <= 600)
    }

    @Test
    fun `和问题完全无关的资料不算出处`() {
        val q = "为什么 Windows 客户端和手机看到的对话不一样"
        val off = AskPrompt.Doc(1, "食堂菜单", "本周供应番茄炒蛋和青椒肉丝。")
        val on = AskPrompt.Doc(2, "Windows 客户端与手机对话说明", "因为工作区不同，客户端和手机的对话各自独立。")
        val kept = AskPrompt.support(q, "因为工作区不同", listOf(off, on), listOf(1, 2))
        assertFalse(kept.contains(1))
        assertTrue(kept.contains(2))
    }

    @Test
    fun `短答案挂到问题词命中最多的那篇而不是检索第一名`() {
        val q = "转专业被批准后还能转回原专业吗"
        val first = AskPrompt.Doc(1, "体育学院转专业方案", "转专业需要体测合格。")
        val real = AskPrompt.Doc(2, "人文学院转专业方案", "转专业被批准后不得转回原专业。")
        assertEquals(2, AskPrompt.pick(q, listOf(first, real)))
    }

    @Test
    fun `拒答不算有据`() {
        val docs = listOf(AskPrompt.Doc(1, "随便一篇", "正文里有客户端和手机。"))
        assertTrue(AskPrompt.refused("无"))
        assertTrue(AskPrompt.support("客户端和手机为什么不一样", "无", docs, emptyList()).isEmpty())
    }

    @Test
    fun `单字查询能切出词项`() {
        assertTrue(AskTerms.grams("慧").isNotEmpty())
        assertTrue(AskTerms.grams("慧琳").isNotEmpty())
    }
}