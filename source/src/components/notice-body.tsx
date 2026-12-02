import { Fragment } from "react";
import { Link } from "@tanstack/react-router";

export function NoticeBody({ body }: { body: string }) {
  return body.split(/\r?\n/).map((line, index) => (
    <Fragment key={index}>
      {index > 0 && "\n"}
      {line.trim() === "/audio-notes" ? (
        <Link to="/audio-notes" className="inline-block py-2 font-medium underline">
          다시듣기 보러가기
        </Link>
      ) : (
        line
      )}
    </Fragment>
  ));
}
