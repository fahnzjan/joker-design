"use client";

import { Trash2, Workflow } from "lucide-react";
import { Gallery } from "./collection";
import { Composer } from "./composer";
import { VideoComposer } from "./video/video-composer";
import { CreationHero } from "./creation-hero";
import { NearbyImage } from "./nearby-image";
import { PresetStyles } from "./preset-styles";
import { useStudio } from "./studio-shell";
import { outputSource } from "./workflow";

function formatBoardTime(ts: number) {
  if (!ts) return "";
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const date = new Date(ts);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export default function Home() {
  const {
    home,
    activeBoardId,
    canvas: { images, videoJobs },
    composer,
    presets,
    ready,
    login,
  } = useStudio();
  const {
    boardMode,
    setBoardMode,
    createNewBoard,
    sortedBoards,
    openBoard,
    runningBoards,
    deleteBoard,
  } = home;
  return (
    <>
      <CreationHero
        boardMode={boardMode}
        setBoardMode={setBoardMode}
        create={createNewBoard}
        videoComposer={
          <VideoComposer
            loggedIn={composer.loggedIn}
            login={login}
            ready={ready}
            onVideo={home.openVideo}
            videoJobs={videoJobs}
            showLibraryTools={false}
          />
        }
        composer={<Composer {...composer} footer={ready && <PresetStyles {...presets} />} />}
      >
        {composer.loggedIn &&
          sortedBoards.map((item) => {
            const previewNode =
              item.board.nodes.find((n) => n.results.length > 0 || n.draft.video) ??
              item.board.nodes.find((n) => n.draft.reference) ??
              item.board.nodes[0];
            const video = previewNode?.draft.video;
            const thumb =
              video?.status === "completed" && /^[a-f0-9]{48}$/.test(video.id)
                ? "/api/mira/videos/" + video.id + "/frames/0"
                : previewNode
                  ? outputSource(previewNode, images)
                  : "";
            const isCurrent = item.id === activeBoardId;
            return (
              <article
                className={`board-card board-card-item${isCurrent ? " is-active" : ""}`}
                key={item.id}
              >
                <button
                  type="button"
                  className="board-card-open"
                  onClick={() => openBoard(item.id)}
                  title={`打开画板：${item.title}`}
                >
                  <div className="board-card-preview">
                    {thumb ? (
                      <NearbyImage src={thumb} alt={item.title} enabled={boardMode} />
                    ) : (
                      <div className="board-card-grid" aria-hidden="true">
                        <span className="board-card-grid-icon">
                          <Workflow size={20} />
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="board-card-footer">
                    <strong>{item.title}</strong>
                    <small>
                      {item.board.nodes.length} 节点
                      {item.updatedAt ? ` · ${formatBoardTime(item.updatedAt)}` : ""}
                    </small>
                  </div>
                </button>
                <button
                  type="button"
                  className="board-card-remove"
                  aria-label={`删除画板 ${item.title}`}
                  title="删除画板"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (runningBoards.has(item.id))
                      return composer.notify("该画布有任务正在提交或生成，请稍后再删除");
                    if (window.confirm(`删除画布「${item.title}」？已生成的图片仍保留在作品库中。`))
                      deleteBoard(item.id);
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </article>
            );
          })}
      </CreationHero>
      <Gallery view="inspiration" />
    </>
  );
}
