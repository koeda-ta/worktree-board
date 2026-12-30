## worktree-board

Claude Code のプラグイン worktrees を配布するリポジトリです。

git worktree を、次にやることで分けて並べるボードです。/worktrees で開きます。

- 自分の番: 未コミット、未プッシュ、CI 失敗、未対応の指摘など
- 待ち: CI 実行中、レビュー待ち
- 片付け: マージ済み、クローズ済み
- 作業なし: 変更なし

ボードから次の操作ができます。

- worktree への移動
- worktree の作成（フォルダ名の末尾にランダムな絵文字が付く）
- worktree の削除（フォルダは ~/.Trash に移し、ブランチは残す）
- 片付けの worktree をまとめて削除（すべて削除 ボタン。今いる worktree と元のフォルダは残す）
- PR、起動中のアプリの画面、ターミナル、VS Code を開く

### インストール

```
claude plugin marketplace add koeda-ta/worktree-board
claude plugin install worktrees@worktree-board
```

### 前提

- macOS（open コマンドと ~/.Trash を使う）
- リモートの名前が origin
- PR の状態の表示: ログイン済みの GitHub CLI（gh）
- ターミナルボタン: Ghostty
- VS Code ボタン: Visual Studio Code
- 画面を開くボタン: Docker Compose のサービス名が app で、コンテナ側のポートが 3000

### ライセンス

MIT
