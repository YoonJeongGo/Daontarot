export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      admin_access_events: {
        Row: {
          allowed: boolean
          created_at: string
          id: string
          path: string
          reason: string | null
          roles: string[]
          surface: string
          user_agent: string | null
          user_id: string | null
        }
        Insert: {
          allowed?: boolean
          created_at?: string
          id?: string
          path: string
          reason?: string | null
          roles?: string[]
          surface?: string
          user_agent?: string | null
          user_id?: string | null
        }
        Update: {
          allowed?: boolean
          created_at?: string
          id?: string
          path?: string
          reason?: string | null
          roles?: string[]
          surface?: string
          user_agent?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      app_settings: {
        Row: {
          created_at: string
          key: string
          updated_at: string
          value: Json
        }
        Insert: {
          created_at?: string
          key: string
          updated_at?: string
          value: Json
        }
        Update: {
          created_at?: string
          key?: string
          updated_at?: string
          value?: Json
        }
        Relationships: []
      }
      app_settings_audit: {
        Row: {
          changed_at: string
          changed_by: string | null
          id: string
          key: string
          new_value: Json | null
          old_value: Json | null
          operation: string
        }
        Insert: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          key: string
          new_value?: Json | null
          old_value?: Json | null
          operation: string
        }
        Update: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          key?: string
          new_value?: Json | null
          old_value?: Json | null
          operation?: string
        }
        Relationships: []
      }
      booking_cancel_events: {
        Row: {
          booking_id: string
          created_at: string
          duration_ms: number
          event_type: string
          failure_message: string | null
          id: string
          idempotency_key: string | null
          occurred_at: string
          refund_amount: number | null
          refund_policy: string | null
          source: string
          user_agent: string | null
          user_id: string | null
          was_paid: boolean
        }
        Insert: {
          booking_id: string
          created_at?: string
          duration_ms: number
          event_type: string
          failure_message?: string | null
          id?: string
          idempotency_key?: string | null
          occurred_at: string
          refund_amount?: number | null
          refund_policy?: string | null
          source: string
          user_agent?: string | null
          user_id?: string | null
          was_paid: boolean
        }
        Update: {
          booking_id?: string
          created_at?: string
          duration_ms?: number
          event_type?: string
          failure_message?: string | null
          id?: string
          idempotency_key?: string | null
          occurred_at?: string
          refund_amount?: number | null
          refund_policy?: string | null
          source?: string
          user_agent?: string | null
          user_id?: string | null
          was_paid?: boolean
        }
        Relationships: []
      }
      bookings: {
        Row: {
          is_instant: boolean
          payment_environment: string
          auto_cancelled_at: string | null
          booking_date: string
          booking_time: string
          cancel_reason: string | null
          cancelled_at: string | null
          contact_phone: string | null
          created_at: string
          deposit_flagged_at: string | null
          payment_route: string
          confirmation_basis: string
          deposit_note: string | null
          deposit_reported_at: string | null
          depositor_name: string | null
          due_soon_notified_at: string | null
          duration_min: number
          id: string
          memo: string | null
          overdue_notified_at: string | null
          paid_at: string | null
          party_size: number
          payment_due_at: string | null
          payment_key: string | null
          payment_method: string
          payment_method_detail: string | null
          payment_order_id: string | null
          payment_provider: string | null
          payment_receipt_url: string | null
          payment_status: Database["public"]["Enums"]["payment_status"]
          pending_reschedule_date: string | null
          pending_reschedule_time: string | null
          price: number
          refund_amount: number | null
          refund_note: string | null
          refund_policy_applied: string | null
          refunded_at: string | null
          reschedule_requested_at: string | null
          reschedule_status: string | null
          status: Database["public"]["Enums"]["booking_status"]
          tarotist_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          auto_cancelled_at?: string | null
          booking_date: string
          booking_time: string
          cancel_reason?: string | null
          cancelled_at?: string | null
          contact_phone?: string | null
          created_at?: string
          deposit_flagged_at?: string | null
          payment_route?: string
          confirmation_basis?: string
          deposit_note?: string | null
          deposit_reported_at?: string | null
          depositor_name?: string | null
          due_soon_notified_at?: string | null
          duration_min?: number
          id?: string
          memo?: string | null
          overdue_notified_at?: string | null
          paid_at?: string | null
          party_size?: number
          payment_due_at?: string | null
          payment_key?: string | null
          payment_method?: string
          payment_method_detail?: string | null
          payment_order_id?: string | null
          payment_provider?: string | null
          payment_receipt_url?: string | null
          payment_status?: Database["public"]["Enums"]["payment_status"]
          pending_reschedule_date?: string | null
          pending_reschedule_time?: string | null
          price: number
          refund_amount?: number | null
          refund_note?: string | null
          refund_policy_applied?: string | null
          refunded_at?: string | null
          reschedule_requested_at?: string | null
          reschedule_status?: string | null
          status?: Database["public"]["Enums"]["booking_status"]
          tarotist_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          auto_cancelled_at?: string | null
          booking_date?: string
          booking_time?: string
          cancel_reason?: string | null
          cancelled_at?: string | null
          contact_phone?: string | null
          created_at?: string
          deposit_flagged_at?: string | null
          payment_route?: string
          confirmation_basis?: string
          deposit_note?: string | null
          deposit_reported_at?: string | null
          depositor_name?: string | null
          due_soon_notified_at?: string | null
          duration_min?: number
          id?: string
          memo?: string | null
          overdue_notified_at?: string | null
          paid_at?: string | null
          party_size?: number
          payment_due_at?: string | null
          payment_key?: string | null
          payment_method?: string
          payment_method_detail?: string | null
          payment_order_id?: string | null
          payment_provider?: string | null
          payment_receipt_url?: string | null
          payment_status?: Database["public"]["Enums"]["payment_status"]
          pending_reschedule_date?: string | null
          pending_reschedule_time?: string | null
          price?: number
          refund_amount?: number | null
          refund_note?: string | null
          refund_policy_applied?: string | null
          refunded_at?: string | null
          reschedule_requested_at?: string | null
          reschedule_status?: string | null
          status?: Database["public"]["Enums"]["booking_status"]
          tarotist_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bookings_tarotist_id_fkey"
            columns: ["tarotist_id"]
            isOneToOne: false
            referencedRelation: "tarotists"
            referencedColumns: ["id"]
          },
        ]
      }
      cleanup_alert_emails: {
        Row: {
          claimed_by: string | null
          created_at: string
          error_message: string | null
          id: string
          log_id: string
          recipients: string[]
          sent_at: string | null
          status: string
          updated_at: string
        }
        Insert: {
          claimed_by?: string | null
          created_at?: string
          error_message?: string | null
          id?: string
          log_id: string
          recipients?: string[]
          sent_at?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          claimed_by?: string | null
          created_at?: string
          error_message?: string | null
          id?: string
          log_id?: string
          recipients?: string[]
          sent_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      config_fallback_alert_status_history: {
        Row: {
          alert_id: string
          changed_at: string
          changed_by: string | null
          from_status: string | null
          id: string
          note: string | null
          to_status: string
        }
        Insert: {
          alert_id: string
          changed_at?: string
          changed_by?: string | null
          from_status?: string | null
          id?: string
          note?: string | null
          to_status: string
        }
        Update: {
          alert_id?: string
          changed_at?: string
          changed_by?: string | null
          from_status?: string | null
          id?: string
          note?: string | null
          to_status?: string
        }
        Relationships: [
          {
            foreignKeyName: "config_fallback_alert_status_history_alert_id_fkey"
            columns: ["alert_id"]
            isOneToOne: false
            referencedRelation: "config_fallback_alerts"
            referencedColumns: ["id"]
          },
        ]
      }
      config_fallback_alerts: {
        Row: {
          channels_sent: string[]
          correlation_id: string
          created_at: string
          detail: Json
          env_key: string
          fallback_value: string
          id: string
          notify_errors: Json
          notify_skipped: string | null
          raw_value: string
          reason: string
          resolved_at: string | null
          scope: string
          status: string
          status_note: string | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          channels_sent?: string[]
          correlation_id: string
          created_at?: string
          detail?: Json
          env_key: string
          fallback_value?: string
          id?: string
          notify_errors?: Json
          notify_skipped?: string | null
          raw_value?: string
          reason: string
          resolved_at?: string | null
          scope?: string
          status?: string
          status_note?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          channels_sent?: string[]
          correlation_id?: string
          created_at?: string
          detail?: Json
          env_key?: string
          fallback_value?: string
          id?: string
          notify_errors?: Json
          notify_skipped?: string | null
          raw_value?: string
          reason?: string
          resolved_at?: string | null
          scope?: string
          status?: string
          status_note?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      consultation_notes: {
        Row: {
          author_role: string
          booking_id: string
          cards: Json
          created_at: string
          id: string
          question: string
          result_summary: string
          updated_at: string
        }
        Insert: {
          author_role: string
          booking_id: string
          cards?: Json
          created_at?: string
          id?: string
          question?: string
          result_summary?: string
          updated_at?: string
        }
        Update: {
          author_role?: string
          booking_id?: string
          cards?: Json
          created_at?: string
          id?: string
          question?: string
          result_summary?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "consultation_notes_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
        ]
      }
      export_history: {
        Row: {
          content: string
          created_at: string
          filename: string
          filters: Json | null
          format: string
          id: string
          kind: string
          row_count: number
          title: string
          user_id: string
        }
        Insert: {
          content: string
          created_at?: string
          filename: string
          filters?: Json | null
          format: string
          id?: string
          kind: string
          row_count?: number
          title: string
          user_id: string
        }
        Update: {
          content?: string
          created_at?: string
          filename?: string
          filters?: Json | null
          format?: string
          id?: string
          kind?: string
          row_count?: number
          title?: string
          user_id?: string
        }
        Relationships: []
      }
      kakao_login_errors: {
        Row: {
          code: string
          created_at: string
          detail: Json | null
          id: string
          ip: string | null
          message: string | null
          referer: string | null
          resolved_at: string | null
          resolved_by: string | null
          stage: string
          status: string
          user_agent: string | null
        }
        Insert: {
          code: string
          created_at?: string
          detail?: Json | null
          id?: string
          ip?: string | null
          message?: string | null
          referer?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          stage: string
          status?: string
          user_agent?: string | null
        }
        Update: {
          code?: string
          created_at?: string
          detail?: Json | null
          id?: string
          ip?: string | null
          message?: string | null
          referer?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          stage?: string
          status?: string
          user_agent?: string | null
        }
        Relationships: []
      }
      notifications: {
        Row: {
          destination: string | null
          event_key: string | null
          body: string | null
          booking_id: string | null
          created_at: string
          id: string
          read_at: string | null
          title: string
          type: string
          user_id: string
        }
        Insert: {
          destination?: string | null
          event_key?: string | null
          body?: string | null
          booking_id?: string | null
          created_at?: string
          id?: string
          read_at?: string | null
          title: string
          type?: string
          user_id: string
        }
        Update: {
          destination?: string | null
          event_key?: string | null
          body?: string | null
          booking_id?: string | null
          created_at?: string
          id?: string
          read_at?: string | null
          title?: string
          type?: string
          user_id?: string
        }
        Relationships: []
      }
      ops_dashboard_events: {
        Row: {
          event_type: string
          id: string
          occurred_at: string
        }
        Insert: {
          event_type: string
          id?: string
          occurred_at?: string
        }
        Update: {
          event_type?: string
          id?: string
          occurred_at?: string
        }
        Relationships: []
      }
      payment_settings: {
        Row: {
          account_holder: string
          account_number: string
          bank_name: string
          created_at: string
          id: string
          instructions: string | null
          is_active: boolean
          toss_link: string | null
          updated_at: string
        }
        Insert: {
          account_holder: string
          account_number: string
          bank_name: string
          created_at?: string
          id?: string
          instructions?: string | null
          is_active?: boolean
          toss_link?: string | null
          updated_at?: string
        }
        Update: {
          account_holder?: string
          account_number?: string
          bank_name?: string
          created_at?: string
          id?: string
          instructions?: string | null
          is_active?: boolean
          toss_link?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      payment_webhook_cleanup_logs: {
        Row: {
          created_at: string
          deleted_failed: number
          deleted_processed: number
          duration_ms: number
          failed_cutoff: string
          failed_days: number
          id: string
          processed_cutoff: string
          processed_days: number
          source: string
          triggered_by: string | null
        }
        Insert: {
          created_at?: string
          deleted_failed?: number
          deleted_processed?: number
          duration_ms?: number
          failed_cutoff: string
          failed_days: number
          id?: string
          processed_cutoff: string
          processed_days: number
          source?: string
          triggered_by?: string | null
        }
        Update: {
          created_at?: string
          deleted_failed?: number
          deleted_processed?: number
          duration_ms?: number
          failed_cutoff?: string
          failed_days?: number
          id?: string
          processed_cutoff?: string
          processed_days?: number
          source?: string
          triggered_by?: string | null
        }
        Relationships: []
      }
      payment_webhook_events: {
        Row: {
          booking_id: string | null
          created_at: string
          duration_ms: number | null
          error_code: string | null
          error_detail: Json | null
          error_message: string | null
          error_stack: string | null
          event_id: string
          event_type: string
          failure_stage: string | null
          id: string
          payload: Json
          processed_at: string | null
          provider: string
          response_status: number | null
          status: string
          updated_at: string
        }
        Insert: {
          booking_id?: string | null
          created_at?: string
          duration_ms?: number | null
          error_code?: string | null
          error_detail?: Json | null
          error_message?: string | null
          error_stack?: string | null
          event_id: string
          event_type: string
          failure_stage?: string | null
          id?: string
          payload?: Json
          processed_at?: string | null
          provider?: string
          response_status?: number | null
          status?: string
          updated_at?: string
        }
        Update: {
          booking_id?: string | null
          created_at?: string
          duration_ms?: number | null
          error_code?: string | null
          error_detail?: Json | null
          error_message?: string | null
          error_stack?: string | null
          event_id?: string
          event_type?: string
          failure_stage?: string | null
          id?: string
          payload?: Json
          processed_at?: string | null
          provider?: string
          response_status?: number | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_webhook_events_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          display_name: string | null
          id: string
          kakao_id: string | null
          nickname: string | null
          phone: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          id?: string
          kakao_id?: string | null
          nickname?: string | null
          phone?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string | null
          id?: string
          kakao_id?: string | null
          nickname?: string | null
          phone?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      role_permissions: {
        Row: {
          created_at: string
          id: string
          permission: string
          role: Database["public"]["Enums"]["app_role"]
        }
        Insert: {
          created_at?: string
          id?: string
          permission: string
          role: Database["public"]["Enums"]["app_role"]
        }
        Update: {
          created_at?: string
          id?: string
          permission?: string
          role?: Database["public"]["Enums"]["app_role"]
        }
        Relationships: []
      }
      tarot_readings: {
        Row: {
          cards: Json
          created_at: string
          id: string
          interpretation: string | null
          question: string
          user_id: string
        }
        Insert: {
          cards: Json
          created_at?: string
          id?: string
          interpretation?: string | null
          question: string
          user_id: string
        }
        Update: {
          cards?: Json
          created_at?: string
          id?: string
          interpretation?: string | null
          question?: string
          user_id?: string
        }
        Relationships: []
      }
      tarotist_availability: {
        Row: {
          created_at: string
          day_of_week: number
          end_time: string
          id: string
          is_active: boolean
          slot_duration_min: number
          start_time: string
          tarotist_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          day_of_week: number
          end_time: string
          id?: string
          is_active?: boolean
          slot_duration_min?: number
          start_time: string
          tarotist_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          day_of_week?: number
          end_time?: string
          id?: string
          is_active?: boolean
          slot_duration_min?: number
          start_time?: string
          tarotist_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tarotist_availability_tarotist_id_fkey"
            columns: ["tarotist_id"]
            isOneToOne: false
            referencedRelation: "tarotists"
            referencedColumns: ["id"]
          },
        ]
      }
      tarotists: {
        Row: {
          bio: string | null
          created_at: string
          id: string
          is_active: boolean
          name: string
          price_30min: number
          rating: number
          reviews_count: number
          slug: string
          specialty: string
          title: string
          updated_at: string
          user_id: string | null
          years: number
        }
        Insert: {
          bio?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          price_30min: number
          rating?: number
          reviews_count?: number
          slug: string
          specialty: string
          title: string
          updated_at?: string
          user_id?: string | null
          years?: number
        }
        Update: {
          bio?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          price_30min?: number
          rating?: number
          reviews_count?: number
          slug?: string
          specialty?: string
          title?: string
          updated_at?: string
          user_id?: string | null
          years?: number
        }
        Relationships: []
      }
      user_preferences: {
        Row: {
          admin_kakao_error_filters: Json | null
          admin_timezone_notice_default_open: boolean
          booking_email_enabled: boolean
          created_at: string
          id: string
          marketing_email_enabled: boolean
          reading_email_enabled: boolean
          updated_at: string
          user_id: string
        }
        Insert: {
          admin_kakao_error_filters?: Json | null
          admin_timezone_notice_default_open?: boolean
          booking_email_enabled?: boolean
          created_at?: string
          id?: string
          marketing_email_enabled?: boolean
          reading_email_enabled?: boolean
          updated_at?: string
          user_id: string
        }
        Update: {
          admin_kakao_error_filters?: Json | null
          admin_timezone_notice_default_open?: boolean
          booking_email_enabled?: boolean
          created_at?: string
          id?: string
          marketing_email_enabled?: boolean
          reading_email_enabled?: boolean
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      cancel_overdue_unpaid_bookings: {
        Args: { _grace_hours?: number }
        Returns: number
      }
      claim_cleanup_alert_email: {
        Args: { _log_id: string; _recipients: string[] }
        Returns: boolean
      }
      cleanup_payment_webhook_events: {
        Args: never
        Returns: {
          deleted_failed: number
          deleted_processed: number
        }[]
      }
      finish_cleanup_alert_email: {
        Args: { _error?: string; _log_id: string; _ok: boolean }
        Returns: undefined
      }
      get_booked_slots:
        | {
            Args: { _booking_date: string; _tarotist_id: string }
            Returns: {
              booking_time: string
            }[]
          }
        | {
            Args: {
              _booking_date: string
              _tarotist_id: string
              _time_from?: string
              _time_to?: string
            }
            Returns: {
              booking_time: string
            }[]
          }
      get_booking_ops_stats: {
        Args: { _from: string; _statuses?: string[]; _to: string }
        Returns: {
          cancelled_bookings: number
          completed_bookings: number
          confirm_rate: number
          confirmed_bookings: number
          paid_amount: number
          pending_bookings: number
          refunded_amount: number
          refunded_bookings: number
          total_bookings: number
          total_guests: number
          unpaid_amount: number
          unpaid_bookings: number
        }[]
      }
      get_tarotist_booking_stats: {
        Args: { _tarotist_id: string }
        Returns: {
          completed_bookings: number
          paid_bookings: number
          total_bookings: number
        }[]
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      list_booking_ops_rows: {
        Args: {
          _from: string
          _limit?: number
          _statuses?: string[]
          _to: string
        }
        Returns: {
          booking_date: string
          booking_time: string
          created_at: string
          depositor_name: string
          duration_min: number
          id: string
          paid_at: string
          party_size: number
          payment_status: string
          price: number
          refund_amount: number
          refunded_at: string
          status: string
          tarotist_name: string
        }[]
      }
      list_overdue_unpaid_bookings: {
        Args: { _grace_hours?: number }
        Returns: {
          booking_date: string
          booking_time: string
          created_at: string
          depositor_name: string
          id: string
          overdue_hours: number
          party_size: number
          payment_due_at: string
          price: number
          status: string
          tarotist_name: string
        }[]
      }
      list_unpaid_aging: {
        Args: { _days?: number }
        Returns: {
          auto_cancelled_at: string
          booking_date: string
          booking_time: string
          cancel_reason: string
          created_at: string
          depositor_name: string
          hours_to_resolution: number
          id: string
          paid_at: string
          payment_due_at: string
          payment_status: string
          price: number
          status: string
          tarotist_name: string
        }[]
      }
      my_permissions: {
        Args: never
        Returns: {
          permission: string
        }[]
      }
      notify_overdue_unpaid_bookings: { Args: never; Returns: number }
      report_booking_deposit: {
        Args: { _booking_id: string; _depositor_name: string; _memo?: string }
        Returns: {
          already_reported: boolean
          deposit_reported_at: string | null
          depositor_name: string
          id: string
          paid_at: string | null
          payment_status: string
          status: string
        }[]
      }
      set_booking_cancel_reason: {
        Args: { _booking_id: string; _reason: string }
        Returns: {
          cancel_reason: string
          id: string
        }[]
      }
      set_booking_payment_status: {
        Args: {
          _booking_id: string
          _note?: string
          _refund_amount?: number
          _status: string
        }
        Returns: {
          id: string
          paid_at: string
          payment_status: string
          refund_amount: number
          refunded_at: string
        }[]
      }
    }
    Enums: {
      app_role: "admin" | "user" | "ops_viewer"
      booking_status:
        | "pending_payment"
        | "confirmed"
        | "completed"
        | "cancelled"
      payment_status: "unpaid" | "paid" | "refunded"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "user", "ops_viewer"],
      booking_status: [
        "pending_payment",
        "confirmed",
        "completed",
        "cancelled",
      ],
      payment_status: ["unpaid", "paid", "refunded"],
    },
  },
} as const
