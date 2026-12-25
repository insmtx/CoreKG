import type { ReactNode } from 'react'
import { Button, Empty, Result, Skeleton } from 'antd'
import { space } from '../design/tokens'

export type PageStateProps =
  | { kind: 'loading'; rows?: number }
  | { kind: 'empty'; title: string; action?: ReactNode }
  | {
      kind: 'error'
      message: string
      title?: string
      retryLabel?: string
      onRetry?: () => void
    }
  | { kind: 'forbidden'; message?: string; title?: string }

/** 数据视图的加载 / 空 / 错误 / 无权限四态。 */
export function PageState(props: PageStateProps) {
  const wrap = (children: ReactNode) => (
    <div style={{ padding: space.xl, width: '100%' }}>{children}</div>
  )

  switch (props.kind) {
    case 'loading':
      return wrap(<Skeleton active paragraph={{ rows: props.rows ?? 4 }} />)
    case 'empty':
      return wrap(<Empty description={props.title}>{props.action}</Empty>)
    case 'error':
      return wrap(
        <Result
          status='error'
          title={props.title ?? '加载失败'}
          subTitle={props.message}
          extra={
            props.onRetry ? (
              <Button type='primary' onClick={props.onRetry}>
                {props.retryLabel ?? '重试'}
              </Button>
            ) : undefined
          }
        />,
      )
    case 'forbidden':
      return wrap(
        <Result
          status='403'
          title={props.title ?? '没有权限访问该内容'}
          subTitle={props.message}
        />,
      )
  }
}
