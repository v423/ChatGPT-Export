'use strict';

const { renderRichContent } = require('./rich-content');

const cases = [
  ['layout', '布局、卡片、间距', '<card gap={3}><title>布局预览</title><row gap={2}><col><text>列一</text><caption>说明</caption></col><box flex="1" background="surface" padding={2}><label>列二</label><spacer height="8px"/><divider/><badge pill>状态</badge></box></row><grid columns={3} gap={2}><grid-item span={2}>跨列</grid-item><grid-item>常规</grid-item></grid><flow gap={1}><flow-item>项目 A</flow-item><pressable>项目 B</pressable></flow></card>'],
  ['text', '文字、格式、公式、图标', '<box gap={2}><text>普通 <bold>粗体</bold> · <italic>斜体</italic> · <underline>下划线</underline> · <strikethrough>删除</strikethrough> · <code>node --version</code></text><text>公式 <math>\\frac{1}{2}x^2</math> · <icon name="check"/> <favicon alt="站点图标"/></text><blockquote>引文</blockquote><list><list-item>有序样例的第一项</list-item><list-item>第二项</list-item></list></box>'],
  ['references', '实体、链接、引用', '<row align="center" gap={2}><Entity category="项目" value="ChatGPT Archive"/><Link url="https://example.com/" title="示例项目"/><Cite refs={["example"]}/><CodeCite ref="code-1"/><FileCite ref="file-1"/></row>'],
  ['media', '媒体及缺失附件回退', '<row gap={2}><AsyncImageGroup><AsyncImage query="第一张图（缺少本地文件）" maxWidth="150px" aspectRatio="4:3"/><AsyncImage query="第二张图" maxWidth="150px"/></AsyncImageGroup><AsyncVideo query="教学视频"/></row>\n\n![外部图片（仅显示提示）](https://example.com/image.png)'],
  ['tables', '表格与跨行跨列', '<table><table-section header={true}><table-row><table-cell header={true} colSpan={2}>导入情况</table-cell></table-row></table-section><table-section><table-row><table-cell rowSpan={2}>会话</table-cell><table-cell align="right">4</table-cell></table-row><table-row><table-cell align="right">7</table-cell></table-row></table-section></table>\n\n| 项目 | 条数 |\n| --- | ---: |\n| 附件 | 7 |'],
  ...['bar', 'line', 'scatter', 'pie'].map(type => [
    'chart-' + type, '图表 · ' + type,
    '<Chart content={' + JSON.stringify({
      chartType: type, xKey: 'x', nameKey: 'label', valueKey: 'count',
      series: [{ dataKey: 'count' }], data: [
        { x: 1, label: '已完成', count: 7 }, { x: 2, label: '处理中', count: 3 }, { x: 3, label: '待处理', count: 4 }
      ]
    }) + '}/>'
  ]),
  ['diagram', 'Mermaid 流程图与代码', '```mermaid\nflowchart TD\nA[导入] --> B{校验}\nB -->|成功| C[浏览]\nB -->|失败| D[诊断]\n```\n\n<CodeBlock language="js">const ready = true;</CodeBlock>'],
  ['map', '地图摘要、写作块、建议', '<MapWidgetV2 title="路线建议" origin="起点" points={[{name:"图书馆",notes:"第一站"},{name:"美术馆",notes:"第二站"}]}/><WritingBlock><title>写作草稿</title>待完善内容。</WritingBlock><FollowUpPillGroup><FollowUp label="继续完善"/><FollowUp>比较不同方案</FollowUp></FollowUpPillGroup>'],
  ['template', '交互模板 · 桌面任务看板（只读）', [
    '{@body const [view, setView] = DIL.useState("grid")}',
    '<card gap={3}><segmented-control options={[{label:"宫格",value:"grid"},{label:"列表",value:"list"}]} value={view} onChange={setView}/>',
    '{#if view==="grid"}<grid columns={2} gap={2}>',
    '{#each [{name:"修复导入",status:"完成"},{name:"验证渲染",status:"检查中"}] as task,i}',
    '<grid-item background="panel"><text>{i}: <bold>{task.name}</bold></text><badge>{task.status}</badge></grid-item>',
    '{/each}</grid>{:else}<text>列表模式</text>{/if}',
    '<radio-group value="desktop"><radio value="desktop">桌面版</radio><radio value="browser">浏览器版</radio></radio-group>',
    '<checkbox checked={true}>检查归档</checkbox><button onClick={setView}>切换视图</button></card>'
  ].join('\n')],
  ['fallback', 'AppBlock 与原样文本', '<AppBlock><script>archivedExample()</script></AppBlock><escape>literal text</escape>']
];

function renderComponentLab() {
  const sources = [{ id: 'example', title: '示例文档', url: 'https://example.com/' }];
  const sections = cases.map(([id, title, sample]) =>
    '<section class="message" id="' + id + '"><h2>' + title + '</h2><div class="message-content">' +
    renderRichContent(sample, { sources }) + '</div></section>');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>可视化组件测试</title>' +
    '<link rel="stylesheet" href="/styles.css"></head><body><main class="messages component-lab">' +
    '<a class="component-lab-link" href="/">返回阅读器</a><h1>可视化组件测试</h1>' +
    '<p>这些合成样例使用阅读器实际的解析器与样式。交互模板仅展示归档中的默认状态。</p>' +
    sections.join('') + '</main></body></html>';
}

module.exports = { cases, renderComponentLab };
