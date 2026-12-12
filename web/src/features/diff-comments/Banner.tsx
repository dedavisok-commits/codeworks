import type { SlotProps } from '../types';
import CommentBar from './CommentBar';
import { useComments } from './store';

/** The Changes tab's banner (slot changes.banner): the project's line comments waiting, with Review and send, while any are. */
export default function DiffCommentsBanner({ cwd, session }: SlotProps['changes.banner']) {
  const [list, setList] = useComments(cwd);
  return <CommentBar project={cwd} session={session} list={list} setList={setList} compact />;
}
