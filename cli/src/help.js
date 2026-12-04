import { VERSION } from './context.js';

export const USAGE = `minidocs ${VERSION} — MiniDocs 极简智库命令行

用法:
  minidocs <命令> [参数]

认证与配置:
  login --base <URL> [--token <mdt_...>] [--org <slug>]   保存地址与令牌（令牌只存本地）
  logout [--all]                                          清除令牌；--all 连同地址一起删
  whoami                                                  当前账号与可切换的组织

组织与知识库:
  org list                                                我加入的组织
  org members                                             组织成员与用户 ID
  org use <slug>                                          记住默认组织
  kb list [--keyword <词>] [--visibility <public|org|private>]
  kb create <名称> [--visibility v] [--description 描述] [--tags a,b] [--use]
  kb show [<slug>]                                        库详情（默认当前库）
  kb update [<slug>] [--name 名称] [--description 描述 | --clear-description]
           [--tags a,b | --clear-tags] [--visibility v]    改库属性（封面用 kb cover）
  kb cover set <图片|https://地址> | clear | show          上传 / 外链 / 清空封面
  kb maintain <owner_only|members|org_all>                维护档位
  kb member list                                          维护名单
  kb member add <用户名|ID> --role <editor|viewer>         授权维护
  kb member remove <用户名|ID>                             移出名单
  kb use <slug>                                           记住默认知识库
  kb rm [<slug>] --yes                                    删除知识库（不可恢复）

文档:
  tree [--depth <n>] [--refresh]                           目录树（--refresh 重建缓存）
  doc get <路径> [--out <文件>] [--meta]                   读原文（默认打到 stdout）
  doc new <路径> [--content <文本> | --file <文件>]        新建文档
  doc put <路径> [--content <文本> | --file <文件> | --stdin] [--create] [--dry-run]
                                                          改文档（内部自动加锁 + 基线）
  doc rm <路径> [更多路径…] [--dry-run] --yes              删除（多项走批量接口，≤200）
  doc mv <路径> --to <目录> [--mkdir]                        移动（--mkdir 目标目录不存在时自动建）
  doc rename <路径> --name <新名字>                        重命名
  doc mkdir <目录> [更多目录…]                             建目录（已存在视作成功）
  doc lock <路径>                                         查编辑锁持有者与过期时间
  doc unlock <路径>                                       释放编辑锁（管理员可强制）

检索:
  search <关键词> [--kb <slug>] [--page 1] [--size 20]     全文检索（按门户可见范围，未发布库搜不到）

导入与图片:
  import <目录|zip|文件...> [--target <子目录>] [--flatten] [--dry-run]
         [--batch-size <条目/批>] [--max-bytes <字节/批>]
                                                          批量导入（保留最外层目录）
  asset upload <图片> [--doc <文档路径>]                    上传图片，给出可直接粘贴的 Markdown

调试:
  api <GET|POST|PUT|DELETE> </api/...> [--data <JSON> | --file <文件>]

全局参数:
  --base <URL> --token <令牌> --org <slug> --kb <slug>     临时覆盖配置
  --json          输出单份 JSON（脚本/agent 用）
  --yes           跳过破坏性操作的确认
  --dry-run       只预览，不写任何内容
  --verbose       打印每次请求
  --quiet         只输出必要内容

示例:
  minidocs login --base https://docs.example.com --token mdt_xxx
  minidocs kb create 产品手册 --visibility org --use
  minidocs kb update --tags 手册,产品 --description "对外产品文档"
  minidocs kb cover set ./cover.png
  minidocs kb member add zhangsan --role editor
  minidocs import ./资料 --target 迁移 --dry-run
  minidocs search 安装 --kb 产品手册
  minidocs doc put 迁移/入门.md --file ./入门.md

退出码:
  0 成功   2 参数   3 认证   4 权限   5 不存在   6 冲突
  7 保存基线过期   8 内容过大   9 网络/服务端   10 导入部分失败
`;

export function helpText() {
  return USAGE;
}
