import { chooseMove } from '../shared/ai'
self.onmessage = ({ data }) => self.postMessage(chooseMove(data.board, data.level))
