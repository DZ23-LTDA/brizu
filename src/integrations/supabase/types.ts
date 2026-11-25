export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      actual_consumptions: {
        Row: {
          actual_quantity: number
          appointment_id: string
          created_at: string
          expected_quantity: number
          id: string
          product_id: string
          recorded_by: string | null
          shop_id: string
          template_id: string | null
          unit: string
        }
        Insert: {
          actual_quantity: number
          appointment_id: string
          created_at?: string
          expected_quantity: number
          id?: string
          product_id: string
          recorded_by?: string | null
          shop_id: string
          template_id?: string | null
          unit?: string
        }
        Update: {
          actual_quantity?: number
          appointment_id?: string
          created_at?: string
          expected_quantity?: number
          id?: string
          product_id?: string
          recorded_by?: string | null
          shop_id?: string
          template_id?: string | null
          unit?: string
        }
        Relationships: [
          {
            foreignKeyName: "actual_consumptions_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "actual_consumptions_product_id_fkey"
            columns: ["product_id"]
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "actual_consumptions_product_id_fkey"
            columns: ["product_id"]
            referencedRelation: "v_low_stock"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "actual_consumptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "actual_consumptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "actual_consumptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "actual_consumptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "actual_consumptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "actual_consumptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "actual_consumptions_template_id_fkey"
            columns: ["template_id"]
            referencedRelation: "service_consumption_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      aesthetic_anamnesis: {
        Row: {
          answers: Json
          client_id: string
          created_at: string
          id: string
          performed_at: string
          performed_by: string | null
          shop_id: string
        }
        Insert: {
          answers?: Json
          client_id: string
          created_at?: string
          id?: string
          performed_at?: string
          performed_by?: string | null
          shop_id: string
        }
        Update: {
          answers?: Json
          client_id?: string
          created_at?: string
          id?: string
          performed_at?: string
          performed_by?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "aesthetic_anamnesis_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_usage_logs: {
        Row: {
          completion_tokens: number | null
          created_at: string
          error_message: string | null
          estimated_cost: number | null
          fallback_from: string | null
          fallback_reason: string | null
          feature: string
          id: string
          latency_ms: number
          model: string | null
          prompt_tokens: number | null
          provider: string | null
          shop_id: string | null
          status: string
          total_tokens: number | null
          user_id: string | null
        }
        Insert: {
          completion_tokens?: number | null
          created_at?: string
          error_message?: string | null
          estimated_cost?: number | null
          fallback_from?: string | null
          fallback_reason?: string | null
          feature: string
          id?: string
          latency_ms?: number
          model?: string | null
          prompt_tokens?: number | null
          provider?: string | null
          shop_id?: string | null
          status: string
          total_tokens?: number | null
          user_id?: string | null
        }
        Update: {
          completion_tokens?: number | null
          created_at?: string
          error_message?: string | null
          estimated_cost?: number | null
          fallback_from?: string | null
          fallback_reason?: string | null
          feature?: string
          id?: string
          latency_ms?: number
          model?: string | null
          prompt_tokens?: number | null
          provider?: string | null
          shop_id?: string | null
          status?: string
          total_tokens?: number | null
          user_id?: string | null
        }
        Relationships: []
      }
      appointment_holds: {
        Row: {
          client_id: string | null
          created_at: string
          ends_at: string
          expires_at: string
          held_by: string
          id: string
          professional_id: string
          service_id: string | null
          shop_id: string
          starts_at: string
        }
        Insert: {
          client_id?: string | null
          created_at?: string
          ends_at: string
          expires_at: string
          held_by: string
          id?: string
          professional_id: string
          service_id?: string | null
          shop_id: string
          starts_at: string
        }
        Update: {
          client_id?: string | null
          created_at?: string
          ends_at?: string
          expires_at?: string
          held_by?: string
          id?: string
          professional_id?: string
          service_id?: string | null
          shop_id?: string
          starts_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "appointment_holds_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointment_holds_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointment_holds_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointment_holds_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointment_holds_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "appointment_holds_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "appointment_holds_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_holds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_holds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_holds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_holds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      appointment_reminders: {
        Row: {
          active: boolean
          channel: string
          created_at: string
          id: string
          name: string
          offset_minutes: number
          shop_id: string
          template: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          channel?: string
          created_at?: string
          id?: string
          name: string
          offset_minutes?: number
          shop_id: string
          template: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          channel?: string
          created_at?: string
          id?: string
          name?: string
          offset_minutes?: number
          shop_id?: string
          template?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "appointment_reminders_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_reminders_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_reminders_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_reminders_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_reminders_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_reminders_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      appointments: {
        Row: {
          cancellation_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          check_in_token: string | null
          checked_in_at: string | null
          client_id: string | null
          confirmation_sent_at: string | null
          created_at: string
          ends_at: string
          google_event_id: string | null
          id: string
          last_synced_at: string | null
          notes: string | null
          price: number
          professional_id: string
          recurrence_parent_id: string | null
          recurrence_rule: string | null
          reminder_24h_sent_at: string | null
          reminder_2h_sent_at: string | null
          rescheduled_at: string | null
          rescheduled_by: string | null
          review_request_sent_at: string | null
          service_id: string
          shop_id: string
          source: string | null
          starts_at: string
          status: Database["public"]["Enums"]["appointment_status"]
          survey_sent_at: string | null
          sync_status: Database["public"]["Enums"]["sync_status_type"] | null
          sync_version: number
          updated_at: string
          version: number
        }
        Insert: {
          cancellation_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          check_in_token?: string | null
          checked_in_at?: string | null
          client_id?: string | null
          confirmation_sent_at?: string | null
          created_at?: string
          ends_at: string
          google_event_id?: string | null
          id?: string
          last_synced_at?: string | null
          notes?: string | null
          price?: number
          professional_id: string
          recurrence_parent_id?: string | null
          recurrence_rule?: string | null
          reminder_24h_sent_at?: string | null
          reminder_2h_sent_at?: string | null
          rescheduled_at?: string | null
          rescheduled_by?: string | null
          review_request_sent_at?: string | null
          service_id: string
          shop_id: string
          source?: string | null
          starts_at: string
          status?: Database["public"]["Enums"]["appointment_status"]
          survey_sent_at?: string | null
          sync_status?: Database["public"]["Enums"]["sync_status_type"] | null
          sync_version?: number
          updated_at?: string
          version?: number
        }
        Update: {
          cancellation_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          check_in_token?: string | null
          checked_in_at?: string | null
          client_id?: string | null
          confirmation_sent_at?: string | null
          created_at?: string
          ends_at?: string
          google_event_id?: string | null
          id?: string
          last_synced_at?: string | null
          notes?: string | null
          price?: number
          professional_id?: string
          recurrence_parent_id?: string | null
          recurrence_rule?: string | null
          reminder_24h_sent_at?: string | null
          reminder_2h_sent_at?: string | null
          rescheduled_at?: string | null
          rescheduled_by?: string | null
          review_request_sent_at?: string | null
          service_id?: string
          shop_id?: string
          source?: string | null
          starts_at?: string
          status?: Database["public"]["Enums"]["appointment_status"]
          survey_sent_at?: string | null
          sync_status?: Database["public"]["Enums"]["sync_status_type"] | null
          sync_version?: number
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "appointments_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointments_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointments_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointments_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointments_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "appointments_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_recurrence_parent_id_fkey"
            columns: ["recurrence_parent_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "appointments_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_logs: {
        Row: {
          action: string
          actor_id: string | null
          created_at: string
          entity_id: string | null
          entity_type: string
          id: string
          metadata: Json
          shop_id: string
        }
        Insert: {
          action: string
          actor_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type: string
          id?: string
          metadata?: Json
          shop_id: string
        }
        Update: {
          action?: string
          actor_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          id?: string
          metadata?: Json
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      automations: {
        Row: {
          active: boolean
          config: Json
          created_at: string
          id: string
          kind: string
          last_run_at: string | null
          shop_id: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          config?: Json
          created_at?: string
          id?: string
          kind: string
          last_run_at?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          config?: Json
          created_at?: string
          id?: string
          kind?: string
          last_run_at?: string | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "automations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "automations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "automations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "automations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "automations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "automations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      barber_cancellation_policies: {
        Row: {
          created_at: string
          enabled: boolean
          free_window_hours: number
          id: string
          no_show_percent: number
          partial_percent: number
          partial_window_hours: number
          shop_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          free_window_hours?: number
          id?: string
          no_show_percent?: number
          partial_percent?: number
          partial_window_hours?: number
          shop_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          free_window_hours?: number
          id?: string
          no_show_percent?: number
          partial_percent?: number
          partial_window_hours?: number
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "barber_cancellation_policies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_cancellation_policies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_cancellation_policies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_cancellation_policies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_cancellation_policies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_cancellation_policies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      barber_no_show_events: {
        Row: {
          appointment_id: string
          charge_amount: number
          charge_percent: number
          charge_status: string
          charged_at: string | null
          client_id: string | null
          created_at: string
          id: string
          notes: string | null
          professional_id: string | null
          reason: string | null
          scheduled_at: string
          service_id: string | null
          service_value: number
          shop_id: string
          stripe_error: string | null
          stripe_payment_intent_id: string | null
          updated_at: string
        }
        Insert: {
          appointment_id: string
          charge_amount?: number
          charge_percent?: number
          charge_status?: string
          charged_at?: string | null
          client_id?: string | null
          created_at?: string
          id?: string
          notes?: string | null
          professional_id?: string | null
          reason?: string | null
          scheduled_at: string
          service_id?: string | null
          service_value?: number
          shop_id: string
          stripe_error?: string | null
          stripe_payment_intent_id?: string | null
          updated_at?: string
        }
        Update: {
          appointment_id?: string
          charge_amount?: number
          charge_percent?: number
          charge_status?: string
          charged_at?: string | null
          client_id?: string | null
          created_at?: string
          id?: string
          notes?: string | null
          professional_id?: string | null
          reason?: string | null
          scheduled_at?: string
          service_id?: string | null
          service_value?: number
          shop_id?: string
          stripe_error?: string | null
          stripe_payment_intent_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "barber_no_show_events_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      barber_schedule_blocks: {
        Row: {
          created_at: string
          ends_at: string
          id: string
          professional_id: string | null
          reason: string | null
          shop_id: string
          starts_at: string
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          ends_at: string
          id?: string
          professional_id?: string | null
          reason?: string | null
          shop_id: string
          starts_at: string
          title?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          ends_at?: string
          id?: string
          professional_id?: string | null
          reason?: string | null
          shop_id?: string
          starts_at?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "barber_schedule_blocks_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      barber_waiting_list: {
        Row: {
          client_id: string
          created_at: string
          id: string
          notes: string | null
          offered_appointment_id: string | null
          offered_at: string | null
          professional_id: string | null
          service_id: string | null
          shop_id: string
          status: string
          updated_at: string
          window_end: string
          window_start: string
        }
        Insert: {
          client_id: string
          created_at?: string
          id?: string
          notes?: string | null
          offered_appointment_id?: string | null
          offered_at?: string | null
          professional_id?: string | null
          service_id?: string | null
          shop_id: string
          status?: string
          updated_at?: string
          window_end: string
          window_start: string
        }
        Update: {
          client_id?: string
          created_at?: string
          id?: string
          notes?: string | null
          offered_appointment_id?: string | null
          offered_at?: string | null
          professional_id?: string | null
          service_id?: string | null
          shop_id?: string
          status?: string
          updated_at?: string
          window_end?: string
          window_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_offered_appointment_id_fkey"
            columns: ["offered_appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      before_after_photos: {
        Row: {
          appointment_id: string | null
          client_id: string
          created_at: string
          id: string
          metadata: Json
          mime_type: string
          phase: string
          procedure_record_id: string | null
          shop_id: string
          size_bytes: number
          storage_path: string
          uploaded_by: string | null
        }
        Insert: {
          appointment_id?: string | null
          client_id: string
          created_at?: string
          id?: string
          metadata?: Json
          mime_type: string
          phase: string
          procedure_record_id?: string | null
          shop_id: string
          size_bytes: number
          storage_path: string
          uploaded_by?: string | null
        }
        Update: {
          appointment_id?: string | null
          client_id?: string
          created_at?: string
          id?: string
          metadata?: Json
          mime_type?: string
          phase?: string
          procedure_record_id?: string | null
          shop_id?: string
          size_bytes?: number
          storage_path?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "before_after_photos_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "before_after_photos_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "before_after_photos_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "before_after_photos_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "before_after_photos_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "before_after_photos_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "before_after_photos_procedure_record_id_fkey"
            columns: ["procedure_record_id"]
            referencedRelation: "procedure_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "before_after_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "before_after_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "before_after_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "before_after_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "before_after_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "before_after_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      blog_categories: {
        Row: {
          created_at: string
          description: string | null
          id: string
          name: string
          slug: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          name: string
          slug: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          slug?: string
          updated_at?: string
        }
        Relationships: []
      }
      blog_generation_runs: {
        Row: {
          brand: string
          error_message: string | null
          finished_at: string | null
          id: string
          metadata: Json
          post_id: string | null
          started_at: string
          status: string
          trigger: string
          vertical: string
        }
        Insert: {
          brand: string
          error_message?: string | null
          finished_at?: string | null
          id?: string
          metadata?: Json
          post_id?: string | null
          started_at?: string
          status?: string
          trigger?: string
          vertical?: string
        }
        Update: {
          brand?: string
          error_message?: string | null
          finished_at?: string | null
          id?: string
          metadata?: Json
          post_id?: string | null
          started_at?: string
          status?: string
          trigger?: string
          vertical?: string
        }
        Relationships: [
          {
            foreignKeyName: "blog_generation_runs_post_id_fkey"
            columns: ["post_id"]
            referencedRelation: "blog_posts"
            referencedColumns: ["id"]
          },
        ]
      }
      blog_post_tags: {
        Row: {
          post_id: string
          tag_id: string
        }
        Insert: {
          post_id: string
          tag_id: string
        }
        Update: {
          post_id?: string
          tag_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "blog_post_tags_post_id_fkey"
            columns: ["post_id"]
            referencedRelation: "blog_posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blog_post_tags_tag_id_fkey"
            columns: ["tag_id"]
            referencedRelation: "blog_tags"
            referencedColumns: ["id"]
          },
        ]
      }
      blog_posts: {
        Row: {
          author_id: string | null
          author_name: string | null
          brand: string
          canonical_url: string | null
          category_id: string | null
          content_md: string
          content_origin: string
          cover_alt: string | null
          cover_url: string | null
          created_at: string
          excerpt: string | null
          failure_reason: string | null
          generation_metadata: Json | null
          generation_run_id: string | null
          id: string
          og_image_url: string | null
          published_at: string | null
          reading_minutes: number | null
          scheduled_for: string | null
          seo_description: string | null
          seo_title: string | null
          slug: string
          status: string
          title: string
          updated_at: string
          vertical: string
          views_count: number
        }
        Insert: {
          author_id?: string | null
          author_name?: string | null
          brand?: string
          canonical_url?: string | null
          category_id?: string | null
          content_md?: string
          content_origin?: string
          cover_alt?: string | null
          cover_url?: string | null
          created_at?: string
          excerpt?: string | null
          failure_reason?: string | null
          generation_metadata?: Json | null
          generation_run_id?: string | null
          id?: string
          og_image_url?: string | null
          published_at?: string | null
          reading_minutes?: number | null
          scheduled_for?: string | null
          seo_description?: string | null
          seo_title?: string | null
          slug: string
          status?: string
          title: string
          updated_at?: string
          vertical?: string
          views_count?: number
        }
        Update: {
          author_id?: string | null
          author_name?: string | null
          brand?: string
          canonical_url?: string | null
          category_id?: string | null
          content_md?: string
          content_origin?: string
          cover_alt?: string | null
          cover_url?: string | null
          created_at?: string
          excerpt?: string | null
          failure_reason?: string | null
          generation_metadata?: Json | null
          generation_run_id?: string | null
          id?: string
          og_image_url?: string | null
          published_at?: string | null
          reading_minutes?: number | null
          scheduled_for?: string | null
          seo_description?: string | null
          seo_title?: string | null
          slug?: string
          status?: string
          title?: string
          updated_at?: string
          vertical?: string
          views_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "blog_posts_category_id_fkey"
            columns: ["category_id"]
            referencedRelation: "blog_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      blog_tags: {
        Row: {
          created_at: string
          id: string
          name: string
          slug: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          slug: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          slug?: string
        }
        Relationships: []
      }
      brow_mappings: {
        Row: {
          client_id: string
          cloned_from: string | null
          created_at: string
          created_by: string | null
          id: string
          mapping: Json
          shop_id: string
          version: number
        }
        Insert: {
          client_id: string
          cloned_from?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          mapping?: Json
          shop_id: string
          version?: number
        }
        Update: {
          client_id?: string
          cloned_from?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          mapping?: Json
          shop_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "brow_mappings_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_mappings_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_mappings_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_mappings_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_mappings_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brow_profiles: {
        Row: {
          allergies: Json
          brow_condition: string | null
          client_id: string
          created_at: string
          created_by: string | null
          id: string
          notes: string | null
          shop_id: string
          updated_at: string
        }
        Insert: {
          allergies?: Json
          brow_condition?: string | null
          client_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          allergies?: Json
          brow_condition?: string | null
          client_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "brow_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brow_service_records: {
        Row: {
          appointment_id: string | null
          brow_mapping_id: string | null
          client_id: string
          created_at: string
          id: string
          metadata: Json
          notes: string | null
          recorded_by: string | null
          shop_id: string
        }
        Insert: {
          appointment_id?: string | null
          brow_mapping_id?: string | null
          client_id: string
          created_at?: string
          id?: string
          metadata?: Json
          notes?: string | null
          recorded_by?: string | null
          shop_id: string
        }
        Update: {
          appointment_id?: string | null
          brow_mapping_id?: string | null
          client_id?: string
          created_at?: string
          id?: string
          metadata?: Json
          notes?: string | null
          recorded_by?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "brow_service_records_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_service_records_brow_mapping_id_fkey"
            columns: ["brow_mapping_id"]
            referencedRelation: "brow_mappings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      business_hours: {
        Row: {
          break_end: string | null
          break_start: string | null
          closed: boolean
          closes_at: string | null
          created_at: string
          id: string
          opens_at: string | null
          shop_id: string
          updated_at: string
          weekday: number
        }
        Insert: {
          break_end?: string | null
          break_start?: string | null
          closed?: boolean
          closes_at?: string | null
          created_at?: string
          id?: string
          opens_at?: string | null
          shop_id: string
          updated_at?: string
          weekday: number
        }
        Update: {
          break_end?: string | null
          break_start?: string | null
          closed?: boolean
          closes_at?: string | null
          created_at?: string
          id?: string
          opens_at?: string | null
          shop_id?: string
          updated_at?: string
          weekday?: number
        }
        Relationships: [
          {
            foreignKeyName: "business_hours_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "business_hours_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "business_hours_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "business_hours_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "business_hours_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "business_hours_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      calendar_busy_blocks: {
        Row: {
          end_time: string
          id: string
          label: string | null
          professional_id: string
          source: string
          start_time: string
          sync_version: number | null
          synced_at: string
        }
        Insert: {
          end_time: string
          id?: string
          label?: string | null
          professional_id: string
          source?: string
          start_time: string
          sync_version?: number | null
          synced_at?: string
        }
        Update: {
          end_time?: string
          id?: string
          label?: string | null
          professional_id?: string
          source?: string
          start_time?: string
          sync_version?: number | null
          synced_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "calendar_busy_blocks_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "calendar_busy_blocks_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "calendar_busy_blocks_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "calendar_busy_blocks_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
        ]
      }
      campaigns: {
        Row: {
          channel: string
          conversion_count: number
          created_at: string
          created_by: string | null
          delivered_count: number
          id: string
          message: string
          name: string
          response_count: number
          scheduled_at: string | null
          segment: Json
          sent_count: number
          shop_id: string
          status: string
          type: string
          updated_at: string
        }
        Insert: {
          channel?: string
          conversion_count?: number
          created_at?: string
          created_by?: string | null
          delivered_count?: number
          id?: string
          message: string
          name: string
          response_count?: number
          scheduled_at?: string | null
          segment?: Json
          sent_count?: number
          shop_id: string
          status?: string
          type: string
          updated_at?: string
        }
        Update: {
          channel?: string
          conversion_count?: number
          created_at?: string
          created_by?: string | null
          delivered_count?: number
          id?: string
          message?: string
          name?: string
          response_count?: number
          scheduled_at?: string | null
          segment?: Json
          sent_count?: number
          shop_id?: string
          status?: string
          type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_movements: {
        Row: {
          amount_cents: number
          created_at: string
          created_by: string | null
          id: string
          kind: string
          reason: string | null
          session_id: string
          shop_id: string
          updated_at: string
        }
        Insert: {
          amount_cents: number
          created_at?: string
          created_by?: string | null
          id?: string
          kind: string
          reason?: string | null
          session_id: string
          shop_id: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          reason?: string | null
          session_id?: string
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_movements_session_id_fkey"
            columns: ["session_id"]
            referencedRelation: "cash_register_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_register_sessions: {
        Row: {
          closed_at: string | null
          closed_by: string | null
          closing_amount_cents: number | null
          created_at: string
          difference_cents: number | null
          expected_amount_cents: number | null
          id: string
          notes: string | null
          opened_at: string
          opened_by: string
          opening_amount_cents: number
          shop_id: string
          status: string
          updated_at: string
        }
        Insert: {
          closed_at?: string | null
          closed_by?: string | null
          closing_amount_cents?: number | null
          created_at?: string
          difference_cents?: number | null
          expected_amount_cents?: number | null
          id?: string
          notes?: string | null
          opened_at?: string
          opened_by: string
          opening_amount_cents?: number
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          closed_at?: string | null
          closed_by?: string | null
          closing_amount_cents?: number | null
          created_at?: string
          difference_cents?: number | null
          expected_amount_cents?: number | null
          id?: string
          notes?: string | null
          opened_at?: string
          opened_by?: string
          opening_amount_cents?: number
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_register_sessions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_register_sessions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_register_sessions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_register_sessions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_register_sessions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_register_sessions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      chemical_history: {
        Row: {
          category: string
          client_id: string
          created_at: string
          id: string
          notes: string | null
          performed_at: string
          product_name: string
          recorded_by: string | null
          shop_id: string
        }
        Insert: {
          category: string
          client_id: string
          created_at?: string
          id?: string
          notes?: string | null
          performed_at?: string
          product_name: string
          recorded_by?: string | null
          shop_id: string
        }
        Update: {
          category?: string
          client_id?: string
          created_at?: string
          id?: string
          notes?: string | null
          performed_at?: string
          product_name?: string
          recorded_by?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chemical_history_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "chemical_history_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "chemical_history_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chemical_history_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "chemical_history_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "chemical_history_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "chemical_history_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "chemical_history_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "chemical_history_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chemical_history_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "chemical_history_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      client_consents: {
        Row: {
          accepted_at: string | null
          actor_user_id: string | null
          client_id: string
          consent_type: string
          created_at: string
          document_reference: string
          document_version: string
          expires_at: string | null
          id: string
          notes: string | null
          revoked_at: string | null
          shop_id: string
          status: string
          supersedes_id: string | null
        }
        Insert: {
          accepted_at?: string | null
          actor_user_id?: string | null
          client_id: string
          consent_type: string
          created_at?: string
          document_reference: string
          document_version: string
          expires_at?: string | null
          id?: string
          notes?: string | null
          revoked_at?: string | null
          shop_id: string
          status: string
          supersedes_id?: string | null
        }
        Update: {
          accepted_at?: string | null
          actor_user_id?: string | null
          client_id?: string
          consent_type?: string
          created_at?: string
          document_reference?: string
          document_version?: string
          expires_at?: string | null
          id?: string
          notes?: string | null
          revoked_at?: string | null
          shop_id?: string
          status?: string
          supersedes_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_consents_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_consents_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_consents_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_consents_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_consents_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_consents_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_consents_supersedes_id_fkey"
            columns: ["supersedes_id"]
            referencedRelation: "client_consents"
            referencedColumns: ["id"]
          },
        ]
      }
      client_group_members: {
        Row: {
          client_id: string
          created_at: string
          group_id: string
          id: string
          shop_id: string
        }
        Insert: {
          client_id: string
          created_at?: string
          group_id: string
          id?: string
          shop_id: string
        }
        Update: {
          client_id?: string
          created_at?: string
          group_id?: string
          id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_group_members_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_group_members_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_group_members_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_group_members_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_group_members_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_group_members_group_id_fkey"
            columns: ["group_id"]
            referencedRelation: "client_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_group_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_group_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_group_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_group_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_group_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_group_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      client_groups: {
        Row: {
          active: boolean
          color: string | null
          created_at: string
          description: string | null
          id: string
          name: string
          shop_id: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          color?: string | null
          created_at?: string
          description?: string | null
          id?: string
          name: string
          shop_id: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          color?: string | null
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_groups_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_groups_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_groups_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_groups_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_groups_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_groups_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      client_packages: {
        Row: {
          client_id: string
          created_at: string
          expires_at: string | null
          id: string
          package_id: string
          price_paid_cents: number
          purchased_at: string
          sessions_used: number
          shop_id: string
          status: string
          total_sessions: number
          updated_at: string
        }
        Insert: {
          client_id: string
          created_at?: string
          expires_at?: string | null
          id?: string
          package_id: string
          price_paid_cents?: number
          purchased_at?: string
          sessions_used?: number
          shop_id: string
          status?: string
          total_sessions: number
          updated_at?: string
        }
        Update: {
          client_id?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          package_id?: string
          price_paid_cents?: number
          purchased_at?: string
          sessions_used?: number
          shop_id?: string
          status?: string
          total_sessions?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_packages_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_packages_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_packages_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_packages_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_packages_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_packages_package_id_fkey"
            columns: ["package_id"]
            referencedRelation: "service_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      client_photos: {
        Row: {
          appointment_id: string | null
          caption: string | null
          client_id: string
          created_at: string
          created_by: string | null
          id: string
          kind: string
          shop_id: string
          storage_path: string
          taken_at: string
        }
        Insert: {
          appointment_id?: string | null
          caption?: string | null
          client_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          kind: string
          shop_id: string
          storage_path: string
          taken_at?: string
        }
        Update: {
          appointment_id?: string | null
          caption?: string | null
          client_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          shop_id?: string
          storage_path?: string
          taken_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_photos_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_photos_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_photos_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_photos_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_photos_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_photos_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      clients: {
        Row: {
          auth_user_id: string | null
          birthday: string | null
          cashback_balance: number
          created_at: string
          default_payment_method_id: string | null
          email: string | null
          id: string
          loyalty_points: number
          name: string
          notes: string | null
          phone: string
          preferred_professional_id: string | null
          reliability_score: number
          shop_id: string
          stripe_customer_id: string | null
          total_canceled: number
          total_completed: number
          total_no_shows: number
          updated_at: string
          user_id: string | null
        }
        Insert: {
          auth_user_id?: string | null
          birthday?: string | null
          cashback_balance?: number
          created_at?: string
          default_payment_method_id?: string | null
          email?: string | null
          id?: string
          loyalty_points?: number
          name: string
          notes?: string | null
          phone: string
          preferred_professional_id?: string | null
          reliability_score?: number
          shop_id: string
          stripe_customer_id?: string | null
          total_canceled?: number
          total_completed?: number
          total_no_shows?: number
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          auth_user_id?: string | null
          birthday?: string | null
          cashback_balance?: number
          created_at?: string
          default_payment_method_id?: string | null
          email?: string | null
          id?: string
          loyalty_points?: number
          name?: string
          notes?: string | null
          phone?: string
          preferred_professional_id?: string | null
          reliability_score?: number
          shop_id?: string
          stripe_customer_id?: string | null
          total_canceled?: number
          total_completed?: number
          total_no_shows?: number
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "clients_preferred_professional_id_fkey"
            columns: ["preferred_professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_preferred_professional_id_fkey"
            columns: ["preferred_professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "clients_preferred_professional_id_fkey"
            columns: ["preferred_professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_preferred_professional_id_fkey"
            columns: ["preferred_professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      color_formulas: {
        Row: {
          client_id: string
          cloned_from: string | null
          components: Json
          created_at: string
          created_by: string | null
          id: string
          name: string
          notes: string | null
          shop_id: string
          version: number
        }
        Insert: {
          client_id: string
          cloned_from?: string | null
          components?: Json
          created_at?: string
          created_by?: string | null
          id?: string
          name: string
          notes?: string | null
          shop_id: string
          version?: number
        }
        Update: {
          client_id?: string
          cloned_from?: string | null
          components?: Json
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          notes?: string | null
          shop_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "color_formulas_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "color_formulas_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "color_formulas_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "color_formulas_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "color_formulas_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "color_formulas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "color_formulas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "color_formulas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "color_formulas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "color_formulas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "color_formulas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      comanda_items: {
        Row: {
          comanda_id: string
          created_at: string
          id: string
          kind: string
          name: string
          product_id: string | null
          quantity: number
          service_id: string | null
          shop_id: string
          total_cents: number
          unit_price_cents: number
        }
        Insert: {
          comanda_id: string
          created_at?: string
          id?: string
          kind: string
          name: string
          product_id?: string | null
          quantity?: number
          service_id?: string | null
          shop_id: string
          total_cents?: number
          unit_price_cents?: number
        }
        Update: {
          comanda_id?: string
          created_at?: string
          id?: string
          kind?: string
          name?: string
          product_id?: string | null
          quantity?: number
          service_id?: string | null
          shop_id?: string
          total_cents?: number
          unit_price_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "comanda_items_comanda_id_fkey"
            columns: ["comanda_id"]
            referencedRelation: "comandas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_product_id_fkey"
            columns: ["product_id"]
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_product_id_fkey"
            columns: ["product_id"]
            referencedRelation: "v_low_stock"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "comanda_items_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comanda_items_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comanda_items_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comanda_items_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comanda_items_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      comandas: {
        Row: {
          appointment_id: string | null
          client_id: string | null
          closed_at: string | null
          created_at: string
          discount_cents: number
          id: string
          notes: string | null
          opened_at: string
          opened_by: string | null
          payment_method: string | null
          professional_id: string | null
          shop_id: string
          status: string
          total_cents: number
          updated_at: string
        }
        Insert: {
          appointment_id?: string | null
          client_id?: string | null
          closed_at?: string | null
          created_at?: string
          discount_cents?: number
          id?: string
          notes?: string | null
          opened_at?: string
          opened_by?: string | null
          payment_method?: string | null
          professional_id?: string | null
          shop_id: string
          status?: string
          total_cents?: number
          updated_at?: string
        }
        Update: {
          appointment_id?: string | null
          client_id?: string | null
          closed_at?: string | null
          created_at?: string
          discount_cents?: number
          id?: string
          notes?: string | null
          opened_at?: string
          opened_by?: string | null
          payment_method?: string | null
          professional_id?: string | null
          shop_id?: string
          status?: string
          total_cents?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "comandas_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "comandas_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "comandas_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "comandas_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "comandas_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "comandas_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comandas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comandas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comandas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comandas_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      commissions: {
        Row: {
          amount: number
          appointment_id: string | null
          created_at: string
          id: string
          paid_at: string | null
          professional_id: string
          shop_id: string
          status: string
          updated_at: string
        }
        Insert: {
          amount?: number
          appointment_id?: string | null
          created_at?: string
          id?: string
          paid_at?: string | null
          professional_id: string
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          amount?: number
          appointment_id?: string | null
          created_at?: string
          id?: string
          paid_at?: string | null
          professional_id?: string
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "commissions_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "commissions_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "commissions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "commissions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "commissions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "commissions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      conversation_tags: {
        Row: {
          color: string
          created_at: string
          id: string
          name: string
          shop_id: string
          updated_at: string
        }
        Insert: {
          color?: string
          created_at?: string
          id?: string
          name: string
          shop_id: string
          updated_at?: string
        }
        Update: {
          color?: string
          created_at?: string
          id?: string
          name?: string
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversation_tags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "conversation_tags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "conversation_tags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "conversation_tags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversation_tags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "conversation_tags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      coupons: {
        Row: {
          active: boolean
          code: string
          created_at: string
          expires_at: string | null
          id: string
          kind: string
          max_uses: number | null
          shop_id: string
          updated_at: string
          used_count: number
          value: number
        }
        Insert: {
          active?: boolean
          code: string
          created_at?: string
          expires_at?: string | null
          id?: string
          kind?: string
          max_uses?: number | null
          shop_id: string
          updated_at?: string
          used_count?: number
          value: number
        }
        Update: {
          active?: boolean
          code?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          kind?: string
          max_uses?: number | null
          shop_id?: string
          updated_at?: string
          used_count?: number
          value?: number
        }
        Relationships: [
          {
            foreignKeyName: "coupons_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "coupons_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "coupons_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "coupons_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupons_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "coupons_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_payments: {
        Row: {
          amount_cents: number
          appointment_id: string | null
          client_id: string | null
          created_at: string
          currency: string
          customer_name: string
          deposit_amount_cents: number | null
          id: string
          method: string
          platform_fee_cents: number
          provider: string
          provider_payment_id: string | null
          refunded_cents: number
          service_name: string
          shop_id: string
          status: string
          updated_at: string
        }
        Insert: {
          amount_cents: number
          appointment_id?: string | null
          client_id?: string | null
          created_at?: string
          currency?: string
          customer_name?: string
          deposit_amount_cents?: number | null
          id?: string
          method: string
          platform_fee_cents?: number
          provider: string
          provider_payment_id?: string | null
          refunded_cents?: number
          service_name?: string
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          appointment_id?: string | null
          client_id?: string | null
          created_at?: string
          currency?: string
          customer_name?: string
          deposit_amount_cents?: number | null
          id?: string
          method?: string
          platform_fee_cents?: number
          provider?: string
          provider_payment_id?: string | null
          refunded_cents?: number
          service_name?: string
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_payments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_payments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      dead_letter_events: {
        Row: {
          attempt_count: number
          created_at: string
          error: string | null
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id: string
          outbox_event_id: string
          payload: Json
          tenant_id: string
        }
        Insert: {
          attempt_count: number
          created_at?: string
          error?: string | null
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          outbox_event_id: string
          payload?: Json
          tenant_id: string
        }
        Update: {
          attempt_count?: number
          created_at?: string
          error?: string | null
          event_type?: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          outbox_event_id?: string
          payload?: Json
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "dead_letter_events_outbox_event_id_fkey"
            columns: ["outbox_event_id"]
            referencedRelation: "outbox_events"
            referencedColumns: ["id"]
          },
        ]
      }
      demo_requests: {
        Row: {
          created_at: string
          email: string | null
          id: string
          message: string | null
          name: string
          phone: string
          shop_size: string | null
          status: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          email?: string | null
          id?: string
          message?: string | null
          name: string
          phone: string
          shop_size?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          email?: string | null
          id?: string
          message?: string | null
          name?: string
          phone?: string
          shop_size?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      device_tokens: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          platform: string
          tenant_id: string
          token: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          platform: string
          tenant_id: string
          token: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          platform?: string
          tenant_id?: string
          token?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      domain_events: {
        Row: {
          aggregate_id: string
          aggregate_type: string
          attempt_count: number
          correlation_id: string | null
          created_at: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id: string
          idempotency_key: string | null
          last_error: string | null
          payload: Json
          published_at: string | null
          request_id: string | null
          source: string
          tenant_id: string
          version: number
        }
        Insert: {
          aggregate_id: string
          aggregate_type: string
          attempt_count?: number
          correlation_id?: string | null
          created_at?: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          idempotency_key?: string | null
          last_error?: string | null
          payload?: Json
          published_at?: string | null
          request_id?: string | null
          source?: string
          tenant_id: string
          version?: number
        }
        Update: {
          aggregate_id?: string
          aggregate_type?: string
          attempt_count?: number
          correlation_id?: string | null
          created_at?: string
          event_type?: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          idempotency_key?: string | null
          last_error?: string | null
          payload?: Json
          published_at?: string | null
          request_id?: string | null
          source?: string
          tenant_id?: string
          version?: number
        }
        Relationships: []
      }
      equipment: {
        Row: {
          active: boolean
          brand: string | null
          created_at: string
          id: string
          name: string
          notes: string | null
          purchase_date: string | null
          serial_number: string | null
          shop_id: string
          status: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          brand?: string | null
          created_at?: string
          id?: string
          name: string
          notes?: string | null
          purchase_date?: string | null
          serial_number?: string | null
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          brand?: string | null
          created_at?: string
          id?: string
          name?: string
          notes?: string | null
          purchase_date?: string | null
          serial_number?: string | null
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "equipment_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "equipment_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "equipment_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "equipment_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "equipment_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "equipment_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      error_logs: {
        Row: {
          context: Json | null
          created_at: string
          id: string
          message: string
          scope: string
          shop_id: string | null
          stack: string | null
          user_id: string | null
        }
        Insert: {
          context?: Json | null
          created_at?: string
          id?: string
          message: string
          scope: string
          shop_id?: string | null
          stack?: string | null
          user_id?: string | null
        }
        Update: {
          context?: Json | null
          created_at?: string
          id?: string
          message?: string
          scope?: string
          shop_id?: string | null
          stack?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      evolution_instances: {
        Row: {
          connected_at: string | null
          created_at: string
          id: string
          instance_name: string
          last_qr_at: string | null
          phone_jid: string | null
          shop_id: string
          status: string
          updated_at: string
          vault_secret_id: string | null
          webhook_url: string | null
        }
        Insert: {
          connected_at?: string | null
          created_at?: string
          id?: string
          instance_name?: string
          last_qr_at?: string | null
          phone_jid?: string | null
          shop_id: string
          status?: string
          updated_at?: string
          vault_secret_id?: string | null
          webhook_url?: string | null
        }
        Update: {
          connected_at?: string | null
          created_at?: string
          id?: string
          instance_name?: string
          last_qr_at?: string | null
          phone_jid?: string | null
          shop_id?: string
          status?: string
          updated_at?: string
          vault_secret_id?: string | null
          webhook_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "evolution_instances_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "evolution_instances_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "evolution_instances_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "evolution_instances_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evolution_instances_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "evolution_instances_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      feature_flags: {
        Row: {
          created_at: string
          enabled: boolean
          flag_key: string
          id: string
          shop_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          flag_key: string
          id?: string
          shop_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          enabled?: boolean
          flag_key?: string
          id?: string
          shop_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "feature_flags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "feature_flags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "feature_flags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "feature_flags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "feature_flags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "feature_flags_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      finance_categories: {
        Row: {
          active: boolean
          color: string | null
          created_at: string
          id: string
          kind: string
          name: string
          shop_id: string
        }
        Insert: {
          active?: boolean
          color?: string | null
          created_at?: string
          id?: string
          kind: string
          name: string
          shop_id: string
        }
        Update: {
          active?: boolean
          color?: string | null
          created_at?: string
          id?: string
          kind?: string
          name?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "finance_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      finance_entries: {
        Row: {
          amount_cents: number
          appointment_id: string | null
          cash_session_id: string | null
          category_id: string | null
          created_at: string
          created_by: string | null
          description: string | null
          entry_date: string
          id: string
          kind: string
          payment_method: string | null
          shop_id: string
          updated_at: string
        }
        Insert: {
          amount_cents: number
          appointment_id?: string | null
          cash_session_id?: string | null
          category_id?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          entry_date?: string
          id?: string
          kind: string
          payment_method?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          appointment_id?: string | null
          cash_session_id?: string | null
          category_id?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          entry_date?: string
          id?: string
          kind?: string
          payment_method?: string | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "finance_entries_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_cash_session_id_fkey"
            columns: ["cash_session_id"]
            referencedRelation: "cash_register_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_category_id_fkey"
            columns: ["category_id"]
            referencedRelation: "finance_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      financial_ledger_entries: {
        Row: {
          amount_cents: number
          created_at: string
          currency: string
          description: string | null
          entry_type: string
          id: string
          recorded_by: string | null
          shop_id: string
          source_id: string | null
          source_table: string | null
        }
        Insert: {
          amount_cents: number
          created_at?: string
          currency?: string
          description?: string | null
          entry_type: string
          id?: string
          recorded_by?: string | null
          shop_id: string
          source_id?: string | null
          source_table?: string | null
        }
        Update: {
          amount_cents?: number
          created_at?: string
          currency?: string
          description?: string | null
          entry_type?: string
          id?: string
          recorded_by?: string | null
          shop_id?: string
          source_id?: string | null
          source_table?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "financial_ledger_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "financial_ledger_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "financial_ledger_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "financial_ledger_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "financial_ledger_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "financial_ledger_entries_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      google_busy_intervals: {
        Row: {
          busy: boolean
          created_at: string
          ends_at: string
          external_event_id: string | null
          id: string
          professional_id: string
          provider: string
          starts_at: string
        }
        Insert: {
          busy?: boolean
          created_at?: string
          ends_at: string
          external_event_id?: string | null
          id?: string
          professional_id: string
          provider?: string
          starts_at: string
        }
        Update: {
          busy?: boolean
          created_at?: string
          ends_at?: string
          external_event_id?: string | null
          id?: string
          professional_id?: string
          provider?: string
          starts_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "google_busy_intervals_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_busy_intervals_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "google_busy_intervals_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_busy_intervals_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
        ]
      }
      google_calendar_connections: {
        Row: {
          calendar_id: string | null
          created_at: string
          gcal_channel_id: string | null
          gcal_expiration: string | null
          gcal_resource_id: string | null
          google_email: string | null
          id: string
          last_error: string | null
          last_sync_at: string | null
          professional_id: string
          provider: string
          scope: string | null
          status: string
          updated_at: string
          vault_secret_id: string | null
        }
        Insert: {
          calendar_id?: string | null
          created_at?: string
          gcal_channel_id?: string | null
          gcal_expiration?: string | null
          gcal_resource_id?: string | null
          google_email?: string | null
          id?: string
          last_error?: string | null
          last_sync_at?: string | null
          professional_id: string
          provider?: string
          scope?: string | null
          status?: string
          updated_at?: string
          vault_secret_id?: string | null
        }
        Update: {
          calendar_id?: string | null
          created_at?: string
          gcal_channel_id?: string | null
          gcal_expiration?: string | null
          gcal_resource_id?: string | null
          google_email?: string | null
          id?: string
          last_error?: string | null
          last_sync_at?: string | null
          professional_id?: string
          provider?: string
          scope?: string | null
          status?: string
          updated_at?: string
          vault_secret_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "google_calendar_connections_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_calendar_connections_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "google_calendar_connections_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_calendar_connections_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
        ]
      }
      google_connect_invites: {
        Row: {
          created_at: string
          created_by: string | null
          expires_at: string
          id: string
          professional_id: string
          shop_id: string
          status: string
          token_hash: string
          used_at: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          expires_at: string
          id?: string
          professional_id: string
          shop_id: string
          status?: string
          token_hash: string
          used_at?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          expires_at?: string
          id?: string
          professional_id?: string
          shop_id?: string
          status?: string
          token_hash?: string
          used_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "google_connect_invites_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_connect_invites_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "google_connect_invites_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_connect_invites_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_connect_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "google_connect_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "google_connect_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "google_connect_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_connect_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "google_connect_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      hair_profiles: {
        Row: {
          allergies: Json
          client_id: string
          created_at: string
          created_by: string | null
          density: string | null
          hair_type: string | null
          id: string
          notes: string | null
          porosity: string | null
          scalp_condition: string | null
          shop_id: string
          texture: string | null
          updated_at: string
        }
        Insert: {
          allergies?: Json
          client_id: string
          created_at?: string
          created_by?: string | null
          density?: string | null
          hair_type?: string | null
          id?: string
          notes?: string | null
          porosity?: string | null
          scalp_condition?: string | null
          shop_id: string
          texture?: string | null
          updated_at?: string
        }
        Update: {
          allergies?: Json
          client_id?: string
          created_at?: string
          created_by?: string | null
          density?: string | null
          hair_type?: string | null
          id?: string
          notes?: string | null
          porosity?: string | null
          scalp_condition?: string | null
          shop_id?: string
          texture?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hair_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "hair_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "hair_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hair_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "hair_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "hair_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "hair_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "hair_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "hair_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hair_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "hair_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      idempotency_keys: {
        Row: {
          created_at: string
          expires_at: string
          key: string
          response_body: Json | null
          response_status: number | null
          scope: string
        }
        Insert: {
          created_at?: string
          expires_at?: string
          key: string
          response_body?: Json | null
          response_status?: number | null
          scope: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          key?: string
          response_body?: Json | null
          response_status?: number | null
          scope?: string
        }
        Relationships: []
      }
      idempotency_records: {
        Row: {
          created_at: string
          expires_at: string
          id: string
          key: string
          operation: string
          request_hash: string | null
          response: Json | null
          status_code: number | null
          tenant_id: string
        }
        Insert: {
          created_at?: string
          expires_at?: string
          id?: string
          key: string
          operation: string
          request_hash?: string | null
          response?: Json | null
          status_code?: number | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          id?: string
          key?: string
          operation?: string
          request_hash?: string | null
          response?: Json | null
          status_code?: number | null
          tenant_id?: string
        }
        Relationships: []
      }
      integration_logs: {
        Row: {
          created_at: string
          error: string | null
          event: string
          id: string
          kind: string | null
          payload: Json | null
          provider: string
          shop_id: string
          status: string
        }
        Insert: {
          created_at?: string
          error?: string | null
          event: string
          id?: string
          kind?: string | null
          payload?: Json | null
          provider: string
          shop_id: string
          status: string
        }
        Update: {
          created_at?: string
          error?: string | null
          event?: string
          id?: string
          kind?: string | null
          payload?: Json | null
          provider?: string
          shop_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "integration_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "integration_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      integration_providers: {
        Row: {
          config: Json
          created_at: string
          credentials_enc: Json | null
          enabled: boolean
          id: string
          is_default: boolean
          kind: string
          last_checked_at: string | null
          last_error: string | null
          last_status: string | null
          provider: string
          secret_refs: Json
          shop_id: string
          updated_at: string
          usage_count: number
        }
        Insert: {
          config?: Json
          created_at?: string
          credentials_enc?: Json | null
          enabled?: boolean
          id?: string
          is_default?: boolean
          kind: string
          last_checked_at?: string | null
          last_error?: string | null
          last_status?: string | null
          provider: string
          secret_refs?: Json
          shop_id: string
          updated_at?: string
          usage_count?: number
        }
        Update: {
          config?: Json
          created_at?: string
          credentials_enc?: Json | null
          enabled?: boolean
          id?: string
          is_default?: boolean
          kind?: string
          last_checked_at?: string | null
          last_error?: string | null
          last_status?: string | null
          provider?: string
          secret_refs?: Json
          shop_id?: string
          updated_at?: string
          usage_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "integration_providers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_providers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_providers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_providers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "integration_providers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_providers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      lash_mappings: {
        Row: {
          client_id: string
          cloned_from: string | null
          created_at: string
          created_by: string | null
          id: string
          mapping: Json
          shop_id: string
          version: number
        }
        Insert: {
          client_id: string
          cloned_from?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          mapping?: Json
          shop_id: string
          version?: number
        }
        Update: {
          client_id?: string
          cloned_from?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          mapping?: Json
          shop_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "lash_mappings_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_mappings_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_mappings_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_mappings_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_mappings_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_mappings_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      lash_profiles: {
        Row: {
          allergies: Json
          client_id: string
          created_at: string
          created_by: string | null
          id: string
          lash_condition: string | null
          notes: string | null
          shop_id: string
          updated_at: string
        }
        Insert: {
          allergies?: Json
          client_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          lash_condition?: string | null
          notes?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          allergies?: Json
          client_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          lash_condition?: string | null
          notes?: string | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lash_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      lash_service_records: {
        Row: {
          appointment_id: string | null
          client_id: string
          created_at: string
          id: string
          lash_mapping_id: string | null
          metadata: Json
          notes: string | null
          recorded_by: string | null
          shop_id: string
        }
        Insert: {
          appointment_id?: string | null
          client_id: string
          created_at?: string
          id?: string
          lash_mapping_id?: string | null
          metadata?: Json
          notes?: string | null
          recorded_by?: string | null
          shop_id: string
        }
        Update: {
          appointment_id?: string | null
          client_id?: string
          created_at?: string
          id?: string
          lash_mapping_id?: string | null
          metadata?: Json
          notes?: string | null
          recorded_by?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lash_service_records_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_service_records_lash_mapping_id_fkey"
            columns: ["lash_mapping_id"]
            referencedRelation: "lash_mappings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      loyalty_accounts: {
        Row: {
          cashback_cents: number
          client_id: string
          created_at: string
          id: string
          points: number
          shop_id: string
          tier: string
          updated_at: string
        }
        Insert: {
          cashback_cents?: number
          client_id: string
          created_at?: string
          id?: string
          points?: number
          shop_id: string
          tier?: string
          updated_at?: string
        }
        Update: {
          cashback_cents?: number
          client_id?: string
          created_at?: string
          id?: string
          points?: number
          shop_id?: string
          tier?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_accounts_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_accounts_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      loyalty_redemptions: {
        Row: {
          applied_value_cents: number
          appointment_id: string | null
          cashback_spent_cents: number
          client_id: string
          created_at: string
          created_by: string | null
          id: string
          notes: string | null
          points_spent: number
          reward_id: string
          shop_id: string
        }
        Insert: {
          applied_value_cents?: number
          appointment_id?: string | null
          cashback_spent_cents?: number
          client_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          points_spent?: number
          reward_id: string
          shop_id: string
        }
        Update: {
          applied_value_cents?: number
          appointment_id?: string | null
          cashback_spent_cents?: number
          client_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          points_spent?: number
          reward_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_redemptions_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_reward_id_fkey"
            columns: ["reward_id"]
            referencedRelation: "loyalty_rewards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      loyalty_rewards: {
        Row: {
          active: boolean
          cost_cashback_cents: number
          cost_points: number
          created_at: string
          description: string | null
          discount_pct: number | null
          id: string
          kind: string
          min_tier: string
          name: string
          service_id: string | null
          shop_id: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          cost_cashback_cents?: number
          cost_points?: number
          created_at?: string
          description?: string | null
          discount_pct?: number | null
          id?: string
          kind?: string
          min_tier?: string
          name: string
          service_id?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          cost_cashback_cents?: number
          cost_points?: number
          created_at?: string
          description?: string | null
          discount_pct?: number | null
          id?: string
          kind?: string
          min_tier?: string
          name?: string
          service_id?: string | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_rewards_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_rewards_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "loyalty_rewards_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_rewards_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_rewards_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_rewards_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_rewards_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_rewards_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_rewards_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_rewards_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      loyalty_transactions: {
        Row: {
          appointment_id: string | null
          cashback_delta_cents: number
          client_id: string
          created_at: string
          created_by: string | null
          id: string
          kind: string
          points_delta: number
          reason: string | null
          shop_id: string
        }
        Insert: {
          appointment_id?: string | null
          cashback_delta_cents?: number
          client_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          kind: string
          points_delta?: number
          reason?: string | null
          shop_id: string
        }
        Update: {
          appointment_id?: string | null
          cashback_delta_cents?: number
          client_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          points_delta?: number
          reason?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_transactions_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_transactions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_transactions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_analytics: {
        Row: {
          city: string | null
          created_at: string
          event_type: string
          id: string
          metadata: Json | null
          professional_id: string | null
          service_id: string | null
          shop_id: string | null
          source: string | null
          state: string | null
          user_agent: string | null
        }
        Insert: {
          city?: string | null
          created_at?: string
          event_type: string
          id?: string
          metadata?: Json | null
          professional_id?: string | null
          service_id?: string | null
          shop_id?: string | null
          source?: string | null
          state?: string | null
          user_agent?: string | null
        }
        Update: {
          city?: string | null
          created_at?: string
          event_type?: string
          id?: string
          metadata?: Json | null
          professional_id?: string | null
          service_id?: string | null
          shop_id?: string | null
          source?: string | null
          state?: string | null
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_analytics_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_analytics_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_analytics_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_analytics_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_analytics_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_analytics_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_imports: {
        Row: {
          created_at: string
          created_by: string
          duplicate_rows: number
          error_rows: number
          errors: Json
          filename: string
          id: string
          ignored_rows: number
          mapping: Json
          status: string
          success_rows: number
          total_rows: number
          updated_at: string
          updated_rows: number
        }
        Insert: {
          created_at?: string
          created_by: string
          duplicate_rows?: number
          error_rows?: number
          errors?: Json
          filename: string
          id?: string
          ignored_rows?: number
          mapping?: Json
          status?: string
          success_rows?: number
          total_rows?: number
          updated_at?: string
          updated_rows?: number
        }
        Update: {
          created_at?: string
          created_by?: string
          duplicate_rows?: number
          error_rows?: number
          errors?: Json
          filename?: string
          id?: string
          ignored_rows?: number
          mapping?: Json
          status?: string
          success_rows?: number
          total_rows?: number
          updated_at?: string
          updated_rows?: number
        }
        Relationships: []
      }
      marketplace_leads: {
        Row: {
          city: string | null
          client_id: string | null
          converted_appointment_id: string | null
          created_at: string
          id: string
          metadata: Json | null
          professional_id: string | null
          score: number
          service_id: string | null
          session_id: string | null
          shop_id: string
          source: string
          status: string
          updated_at: string
          utm: Json | null
        }
        Insert: {
          city?: string | null
          client_id?: string | null
          converted_appointment_id?: string | null
          created_at?: string
          id?: string
          metadata?: Json | null
          professional_id?: string | null
          score?: number
          service_id?: string | null
          session_id?: string | null
          shop_id: string
          source?: string
          status?: string
          updated_at?: string
          utm?: Json | null
        }
        Update: {
          city?: string | null
          client_id?: string | null
          converted_appointment_id?: string | null
          created_at?: string
          id?: string
          metadata?: Json | null
          professional_id?: string | null
          score?: number
          service_id?: string | null
          session_id?: string | null
          shop_id?: string
          source?: string
          status?: string
          updated_at?: string
          utm?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "marketplace_leads_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "marketplace_leads_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "marketplace_leads_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "marketplace_leads_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "marketplace_leads_converted_appointment_id_fkey"
            columns: ["converted_appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "marketplace_leads_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "marketplace_leads_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_leads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_leads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_leads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_leads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      misticpay_transactions: {
        Row: {
          amount: number
          copy_paste: string | null
          created_at: string
          cycle: string | null
          description: string | null
          e2e: string | null
          event_id: string | null
          fee: number | null
          id: string
          paid_at: string | null
          payer_document: string | null
          payer_name: string | null
          plan: string | null
          qr_code_base64: string | null
          qr_code_url: string | null
          raw: Json | null
          shop_id: string | null
          status: string
          transaction_id: string
          updated_at: string
          user_id: string | null
        }
        Insert: {
          amount: number
          copy_paste?: string | null
          created_at?: string
          cycle?: string | null
          description?: string | null
          e2e?: string | null
          event_id?: string | null
          fee?: number | null
          id?: string
          paid_at?: string | null
          payer_document?: string | null
          payer_name?: string | null
          plan?: string | null
          qr_code_base64?: string | null
          qr_code_url?: string | null
          raw?: Json | null
          shop_id?: string | null
          status?: string
          transaction_id: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          amount?: number
          copy_paste?: string | null
          created_at?: string
          cycle?: string | null
          description?: string | null
          e2e?: string | null
          event_id?: string | null
          fee?: number | null
          id?: string
          paid_at?: string | null
          payer_document?: string | null
          payer_name?: string | null
          plan?: string | null
          qr_code_base64?: string | null
          qr_code_url?: string | null
          raw?: Json | null
          shop_id?: string | null
          status?: string
          transaction_id?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "misticpay_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "misticpay_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "misticpay_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "misticpay_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "misticpay_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "misticpay_transactions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      nail_extension_records: {
        Row: {
          applied_at: string
          client_id: string
          created_at: string
          extension_type: string
          id: string
          metadata: Json
          nail_service_record_id: string | null
          recorded_by: string | null
          shop_id: string
        }
        Insert: {
          applied_at?: string
          client_id: string
          created_at?: string
          extension_type: string
          id?: string
          metadata?: Json
          nail_service_record_id?: string | null
          recorded_by?: string | null
          shop_id: string
        }
        Update: {
          applied_at?: string
          client_id?: string
          created_at?: string
          extension_type?: string
          id?: string
          metadata?: Json
          nail_service_record_id?: string | null
          recorded_by?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "nail_extension_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_extension_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_extension_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_extension_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_extension_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_extension_records_nail_service_record_id_fkey"
            columns: ["nail_service_record_id"]
            referencedRelation: "nail_service_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_extension_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_extension_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_extension_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_extension_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_extension_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_extension_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      nail_profiles: {
        Row: {
          allergies: Json
          client_id: string
          created_at: string
          created_by: string | null
          id: string
          nail_condition: string | null
          notes: string | null
          shape: string | null
          shop_id: string
          updated_at: string
        }
        Insert: {
          allergies?: Json
          client_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          nail_condition?: string | null
          notes?: string | null
          shape?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          allergies?: Json
          client_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          nail_condition?: string | null
          notes?: string | null
          shape?: string | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "nail_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_profiles_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_profiles_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      nail_service_records: {
        Row: {
          appointment_id: string | null
          client_id: string
          created_at: string
          id: string
          maintenance_due_at: string | null
          metadata: Json
          notes: string | null
          recorded_by: string | null
          service_id: string | null
          shop_id: string
        }
        Insert: {
          appointment_id?: string | null
          client_id: string
          created_at?: string
          id?: string
          maintenance_due_at?: string | null
          metadata?: Json
          notes?: string | null
          recorded_by?: string | null
          service_id?: string | null
          shop_id: string
        }
        Update: {
          appointment_id?: string | null
          client_id?: string
          created_at?: string
          id?: string
          maintenance_due_at?: string | null
          metadata?: Json
          notes?: string | null
          recorded_by?: string | null
          service_id?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "nail_service_records_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_service_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_service_records_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "nail_service_records_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_service_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      newsletter_subscribers: {
        Row: {
          confirmed: boolean
          created_at: string
          email: string
          id: string
          source: string | null
          unsubscribed_at: string | null
        }
        Insert: {
          confirmed?: boolean
          created_at?: string
          email: string
          id?: string
          source?: string | null
          unsubscribed_at?: string | null
        }
        Update: {
          confirmed?: boolean
          created_at?: string
          email?: string
          id?: string
          source?: string | null
          unsubscribed_at?: string | null
        }
        Relationships: []
      }
      no_show_rules: {
        Row: {
          created_at: string
          hours_notice_required: number
          id: string
          penalty_pct: number
          shop_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          hours_notice_required?: number
          id?: string
          penalty_pct?: number
          shop_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          hours_notice_required?: number
          id?: string
          penalty_pct?: number
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "no_show_rules_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "no_show_rules_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "no_show_rules_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "no_show_rules_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "no_show_rules_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "no_show_rules_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      nps_responses: {
        Row: {
          appointment_id: string | null
          category: string | null
          client_id: string | null
          comment: string | null
          created_at: string
          id: string
          score: number
          shop_id: string
        }
        Insert: {
          appointment_id?: string | null
          category?: string | null
          client_id?: string | null
          comment?: string | null
          created_at?: string
          id?: string
          score: number
          shop_id: string
        }
        Update: {
          appointment_id?: string | null
          category?: string | null
          client_id?: string | null
          comment?: string | null
          created_at?: string
          id?: string
          score?: number
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "nps_responses_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nps_responses_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nps_responses_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nps_responses_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nps_responses_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nps_responses_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nps_responses_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nps_responses_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nps_responses_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nps_responses_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nps_responses_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nps_responses_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      outbox_events: {
        Row: {
          aggregate_id: string
          attempt_count: number
          channel: string
          created_at: string
          event_id: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id: string
          last_error: string | null
          max_attempts: number
          next_attempt_at: string | null
          payload: Json
          processed_at: string | null
          status: Database["public"]["Enums"]["outbox_status"]
          tenant_id: string
        }
        Insert: {
          aggregate_id: string
          attempt_count?: number
          channel?: string
          created_at?: string
          event_id: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          last_error?: string | null
          max_attempts?: number
          next_attempt_at?: string | null
          payload?: Json
          processed_at?: string | null
          status?: Database["public"]["Enums"]["outbox_status"]
          tenant_id: string
        }
        Update: {
          aggregate_id?: string
          attempt_count?: number
          channel?: string
          created_at?: string
          event_id?: string
          event_type?: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          last_error?: string | null
          max_attempts?: number
          next_attempt_at?: string | null
          payload?: Json
          processed_at?: string | null
          status?: Database["public"]["Enums"]["outbox_status"]
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "outbox_events_event_id_fkey"
            columns: ["event_id"]
            referencedRelation: "domain_events"
            referencedColumns: ["id"]
          },
        ]
      }
      passkey_challenges: {
        Row: {
          challenge: string
          created_at: string
          email: string | null
          expires_at: string
          id: string
          kind: string
          user_id: string | null
        }
        Insert: {
          challenge: string
          created_at?: string
          email?: string | null
          expires_at?: string
          id?: string
          kind: string
          user_id?: string | null
        }
        Update: {
          challenge?: string
          created_at?: string
          email?: string | null
          expires_at?: string
          id?: string
          kind?: string
          user_id?: string | null
        }
        Relationships: []
      }
      payment_provider_events: {
        Row: {
          event_id: string
          event_type: string | null
          id: string
          processed_at: string | null
          processing_error: string | null
          processing_status: string
          provider: string
          raw_payload: Json
          received_at: string
          shop_id: string | null
        }
        Insert: {
          event_id: string
          event_type?: string | null
          id?: string
          processed_at?: string | null
          processing_error?: string | null
          processing_status?: string
          provider: string
          raw_payload?: Json
          received_at?: string
          shop_id?: string | null
        }
        Update: {
          event_id?: string
          event_type?: string | null
          id?: string
          processed_at?: string | null
          processing_error?: string | null
          processing_status?: string
          provider?: string
          raw_payload?: Json
          received_at?: string
          shop_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payment_provider_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_provider_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_provider_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_provider_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_provider_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_provider_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_refunds: {
        Row: {
          amount_cents: number
          appointment_id: string | null
          created_at: string
          id: string
          processed_at: string | null
          provider: string
          reason: string | null
          requested_by: string | null
          shop_id: string
          status: string
        }
        Insert: {
          amount_cents: number
          appointment_id?: string | null
          created_at?: string
          id?: string
          processed_at?: string | null
          provider?: string
          reason?: string | null
          requested_by?: string | null
          shop_id: string
          status?: string
        }
        Update: {
          amount_cents?: number
          appointment_id?: string | null
          created_at?: string
          id?: string
          processed_at?: string | null
          provider?: string
          reason?: string | null
          requested_by?: string | null
          shop_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_refunds_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_settlements: {
        Row: {
          created_at: string
          fee_cents: number
          gross_cents: number
          id: string
          net_cents: number
          provider: string
          provider_reference: string | null
          settled_at: string
          shop_id: string
        }
        Insert: {
          created_at?: string
          fee_cents?: number
          gross_cents: number
          id?: string
          net_cents: number
          provider: string
          provider_reference?: string | null
          settled_at?: string
          shop_id: string
        }
        Update: {
          created_at?: string
          fee_cents?: number
          gross_cents?: number
          id?: string
          net_cents?: number
          provider?: string
          provider_reference?: string | null
          settled_at?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_settlements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_settlements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_settlements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_settlements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_settlements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_settlements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      pix_charges: {
        Row: {
          amount_cents: number
          br_code: string | null
          correlation_id: string
          created_at: string
          expires_at: string | null
          gateway_charge_id: string | null
          id: string
          paid_at: string | null
          plan_code: string
          qr_code_image: string | null
          shop_id: string
          status: string
          updated_at: string
        }
        Insert: {
          amount_cents: number
          br_code?: string | null
          correlation_id: string
          created_at?: string
          expires_at?: string | null
          gateway_charge_id?: string | null
          id?: string
          paid_at?: string | null
          plan_code: string
          qr_code_image?: string | null
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          br_code?: string | null
          correlation_id?: string
          created_at?: string
          expires_at?: string | null
          gateway_charge_id?: string | null
          id?: string
          paid_at?: string | null
          plan_code?: string
          qr_code_image?: string | null
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pix_charges_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "pix_charges_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "pix_charges_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "pix_charges_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pix_charges_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "pix_charges_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_audit_log: {
        Row: {
          action: string
          actor_email: string | null
          actor_id: string | null
          created_at: string
          id: string
          ip_address: string | null
          metadata: Json | null
          reason: string | null
          target_shop_id: string | null
          target_user_id: string | null
          user_agent: string | null
        }
        Insert: {
          action: string
          actor_email?: string | null
          actor_id?: string | null
          created_at?: string
          id?: string
          ip_address?: string | null
          metadata?: Json | null
          reason?: string | null
          target_shop_id?: string | null
          target_user_id?: string | null
          user_agent?: string | null
        }
        Update: {
          action?: string
          actor_email?: string | null
          actor_id?: string | null
          created_at?: string
          id?: string
          ip_address?: string | null
          metadata?: Json | null
          reason?: string | null
          target_shop_id?: string | null
          target_user_id?: string | null
          user_agent?: string | null
        }
        Relationships: []
      }
      platform_health_checks: {
        Row: {
          checked_at: string
          id: string
          latency_ms: number | null
          message: string | null
          metadata: Json
          service: string
          status: string
        }
        Insert: {
          checked_at?: string
          id?: string
          latency_ms?: number | null
          message?: string | null
          metadata?: Json
          service: string
          status: string
        }
        Update: {
          checked_at?: string
          id?: string
          latency_ms?: number | null
          message?: string | null
          metadata?: Json
          service?: string
          status?: string
        }
        Relationships: []
      }
      platform_notifications: {
        Row: {
          created_at: string
          id: string
          kind: string
          message: string | null
          metadata: Json
          read_at: string | null
          resolved_at: string | null
          severity: string
          source_shop_id: string | null
          title: string
        }
        Insert: {
          created_at?: string
          id?: string
          kind: string
          message?: string | null
          metadata?: Json
          read_at?: string | null
          resolved_at?: string | null
          severity?: string
          source_shop_id?: string | null
          title: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          message?: string | null
          metadata?: Json
          read_at?: string | null
          resolved_at?: string | null
          severity?: string
          source_shop_id?: string | null
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "platform_notifications_source_shop_id_fkey"
            columns: ["source_shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "platform_notifications_source_shop_id_fkey"
            columns: ["source_shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "platform_notifications_source_shop_id_fkey"
            columns: ["source_shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "platform_notifications_source_shop_id_fkey"
            columns: ["source_shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "platform_notifications_source_shop_id_fkey"
            columns: ["source_shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "platform_notifications_source_shop_id_fkey"
            columns: ["source_shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_settings: {
        Row: {
          key: string
          updated_at: string
          updated_by: string | null
          value: Json
        }
        Insert: {
          key: string
          updated_at?: string
          updated_by?: string | null
          value?: Json
        }
        Update: {
          key?: string
          updated_at?: string
          updated_by?: string | null
          value?: Json
        }
        Relationships: []
      }
      procedure_records: {
        Row: {
          appointment_id: string | null
          client_id: string
          created_at: string
          id: string
          notes: string | null
          performed_at: string
          professional_id: string | null
          protocol_template_id: string | null
          recorded_by: string | null
          service_id: string | null
          session_number: number
          shop_id: string
        }
        Insert: {
          appointment_id?: string | null
          client_id: string
          created_at?: string
          id?: string
          notes?: string | null
          performed_at?: string
          professional_id?: string | null
          protocol_template_id?: string | null
          recorded_by?: string | null
          service_id?: string | null
          session_number?: number
          shop_id: string
        }
        Update: {
          appointment_id?: string | null
          client_id?: string
          created_at?: string
          id?: string
          notes?: string | null
          performed_at?: string
          professional_id?: string | null
          protocol_template_id?: string | null
          recorded_by?: string | null
          service_id?: string | null
          session_number?: number
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "procedure_records_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "procedure_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "procedure_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "procedure_records_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "procedure_records_protocol_template_id_fkey"
            columns: ["protocol_template_id"]
            referencedRelation: "protocol_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "procedure_records_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "procedure_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "procedure_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "procedure_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "procedure_records_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          active: boolean
          commission_pct: number | null
          cost_cents: number
          created_at: string
          description: string | null
          id: string
          min_stock: number
          name: string
          price_cents: number
          shop_id: string
          sku: string | null
          stock_qty: number
          unit: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          commission_pct?: number | null
          cost_cents?: number
          created_at?: string
          description?: string | null
          id?: string
          min_stock?: number
          name: string
          price_cents?: number
          shop_id: string
          sku?: string | null
          stock_qty?: number
          unit?: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          commission_pct?: number | null
          cost_cents?: number
          created_at?: string
          description?: string | null
          id?: string
          min_stock?: number
          name?: string
          price_cents?: number
          shop_id?: string
          sku?: string | null
          stock_qty?: number
          unit?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      professional_calendar_tokens: {
        Row: {
          access_token: string | null
          access_token_enc: string | null
          calendar_id: string | null
          calendar_name: string | null
          created_at: string
          email: string | null
          error_message: string | null
          expires_at: string | null
          gcal_channel_id: string | null
          gcal_expiration: string | null
          gcal_reler_pendente: boolean
          gcal_reler_pendente_desde: string | null
          gcal_releitura_ate: string | null
          gcal_releitura_id: string | null
          gcal_releitura_inicio: string | null
          gcal_releitura_pedida: boolean
          gcal_renovacao_reserva: string | null
          gcal_renovar_apos: string | null
          gcal_resource_id: string | null
          id: string
          last_synced_at: string | null
          mode: string
          professional_id: string
          provider: string
          refresh_token: string | null
          refresh_token_enc: string | null
          scope: string | null
          state: string
          sync_status: Database["public"]["Enums"]["sync_status_type"] | null
          sync_version: number
          updated_at: string
        }
        Insert: {
          access_token?: string | null
          access_token_enc?: string | null
          calendar_id?: string | null
          calendar_name?: string | null
          created_at?: string
          email?: string | null
          error_message?: string | null
          expires_at?: string | null
          gcal_channel_id?: string | null
          gcal_expiration?: string | null
          gcal_reler_pendente?: boolean
          gcal_reler_pendente_desde?: string | null
          gcal_releitura_ate?: string | null
          gcal_releitura_id?: string | null
          gcal_releitura_inicio?: string | null
          gcal_releitura_pedida?: boolean
          gcal_renovacao_reserva?: string | null
          gcal_renovar_apos?: string | null
          gcal_resource_id?: string | null
          id?: string
          last_synced_at?: string | null
          mode?: string
          professional_id: string
          provider?: string
          refresh_token?: string | null
          refresh_token_enc?: string | null
          scope?: string | null
          state?: string
          sync_status?: Database["public"]["Enums"]["sync_status_type"] | null
          sync_version?: number
          updated_at?: string
        }
        Update: {
          access_token?: string | null
          access_token_enc?: string | null
          calendar_id?: string | null
          calendar_name?: string | null
          created_at?: string
          email?: string | null
          error_message?: string | null
          expires_at?: string | null
          gcal_channel_id?: string | null
          gcal_expiration?: string | null
          gcal_reler_pendente?: boolean
          gcal_reler_pendente_desde?: string | null
          gcal_releitura_ate?: string | null
          gcal_releitura_id?: string | null
          gcal_releitura_inicio?: string | null
          gcal_releitura_pedida?: boolean
          gcal_renovacao_reserva?: string | null
          gcal_renovar_apos?: string | null
          gcal_resource_id?: string | null
          id?: string
          last_synced_at?: string | null
          mode?: string
          professional_id?: string
          provider?: string
          refresh_token?: string | null
          refresh_token_enc?: string | null
          scope?: string | null
          state?: string
          sync_status?: Database["public"]["Enums"]["sync_status_type"] | null
          sync_version?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "professional_calendar_tokens_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_calendar_tokens_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "professional_calendar_tokens_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_calendar_tokens_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
        ]
      }
      professional_regular_schedule: {
        Row: {
          end_time: string
          id: string
          professional_id: string
          shop_id: string
          start_time: string
          weekday: number
        }
        Insert: {
          end_time: string
          id?: string
          professional_id: string
          shop_id: string
          start_time: string
          weekday: number
        }
        Update: {
          end_time?: string
          id?: string
          professional_id?: string
          shop_id?: string
          start_time?: string
          weekday?: number
        }
        Relationships: [
          {
            foreignKeyName: "professional_regular_schedule_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      professional_schedule_exceptions: {
        Row: {
          created_at: string
          end_time: string | null
          exception_date: string
          exception_type: string
          id: string
          professional_id: string
          reason: string | null
          shop_id: string
          start_time: string | null
        }
        Insert: {
          created_at?: string
          end_time?: string | null
          exception_date: string
          exception_type: string
          id?: string
          professional_id: string
          reason?: string | null
          shop_id: string
          start_time?: string | null
        }
        Update: {
          created_at?: string
          end_time?: string | null
          exception_date?: string
          exception_type?: string
          id?: string
          professional_id?: string
          reason?: string | null
          shop_id?: string
          start_time?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "professional_schedule_exceptions_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_schedule_exceptions_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "professional_schedule_exceptions_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_schedule_exceptions_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_schedule_exceptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_schedule_exceptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_schedule_exceptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_schedule_exceptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_schedule_exceptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_schedule_exceptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      professional_services: {
        Row: {
          created_at: string
          professional_id: string
          service_id: string
          shop_id: string
        }
        Insert: {
          created_at?: string
          professional_id: string
          service_id: string
          shop_id: string
        }
        Update: {
          created_at?: string
          professional_id?: string
          service_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "professional_services_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "professional_services_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "professional_services_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      professionals: {
        Row: {
          active: boolean
          commission_pct: number
          created_at: string
          id: string
          name: string
          photo_url: string | null
          shop_id: string
          specialty: string | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          active?: boolean
          commission_pct?: number
          created_at?: string
          id?: string
          name: string
          photo_url?: string | null
          shop_id: string
          specialty?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          active?: boolean
          commission_pct?: number
          created_at?: string
          id?: string
          name?: string
          photo_url?: string | null
          shop_id?: string
          specialty?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          full_name: string | null
          id: string
          locale: string
          notification_preferences: Json
          phone: string | null
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string
          full_name?: string | null
          id: string
          locale?: string
          notification_preferences?: Json
          phone?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          full_name?: string | null
          id?: string
          locale?: string
          notification_preferences?: Json
          phone?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      protocol_executions: {
        Row: {
          executed_at: string
          executed_by: string | null
          id: string
          notes: string | null
          procedure_record_id: string
          protocol_template_id: string | null
          shop_id: string
          steps_completed: Json
        }
        Insert: {
          executed_at?: string
          executed_by?: string | null
          id?: string
          notes?: string | null
          procedure_record_id: string
          protocol_template_id?: string | null
          shop_id: string
          steps_completed?: Json
        }
        Update: {
          executed_at?: string
          executed_by?: string | null
          id?: string
          notes?: string | null
          procedure_record_id?: string
          protocol_template_id?: string | null
          shop_id?: string
          steps_completed?: Json
        }
        Relationships: [
          {
            foreignKeyName: "protocol_executions_procedure_record_id_fkey"
            columns: ["procedure_record_id"]
            referencedRelation: "procedure_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "protocol_executions_protocol_template_id_fkey"
            columns: ["protocol_template_id"]
            referencedRelation: "protocol_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "protocol_executions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_executions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_executions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_executions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "protocol_executions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_executions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      protocol_templates: {
        Row: {
          active: boolean
          category: string | null
          created_at: string
          id: string
          name: string
          shop_id: string
          steps: Json
          updated_at: string
        }
        Insert: {
          active?: boolean
          category?: string | null
          created_at?: string
          id?: string
          name: string
          shop_id: string
          steps?: Json
          updated_at?: string
        }
        Update: {
          active?: boolean
          category?: string | null
          created_at?: string
          id?: string
          name?: string
          shop_id?: string
          steps?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "protocol_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "protocol_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      public_services_cache: {
        Row: {
          cache_key: string
          created_at: string
          expires_at: string
          hits: number
          id: string
          last_hit_at: string | null
          payload: Json
          service: string
          shop_id: string | null
          source: string | null
        }
        Insert: {
          cache_key: string
          created_at?: string
          expires_at: string
          hits?: number
          id?: string
          last_hit_at?: string | null
          payload: Json
          service: string
          shop_id?: string | null
          source?: string | null
        }
        Update: {
          cache_key?: string
          created_at?: string
          expires_at?: string
          hits?: number
          id?: string
          last_hit_at?: string | null
          payload?: Json
          service?: string
          shop_id?: string | null
          source?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "public_services_cache_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "public_services_cache_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "public_services_cache_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "public_services_cache_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_services_cache_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "public_services_cache_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          failure_count: number
          id: string
          last_seen_at: string
          p256dh: string
          shop_id: string | null
          updated_at: string
          user_agent: string | null
          user_id: string
        }
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          failure_count?: number
          id?: string
          last_seen_at?: string
          p256dh: string
          shop_id?: string | null
          updated_at?: string
          user_agent?: string | null
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          failure_count?: number
          id?: string
          last_seen_at?: string
          p256dh?: string
          shop_id?: string | null
          updated_at?: string
          user_agent?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "push_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "push_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "push_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "push_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "push_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "push_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      rate_limit_buckets: {
        Row: {
          count: number
          key: string
          updated_at: string
          window_start: string
        }
        Insert: {
          count?: number
          key: string
          updated_at?: string
          window_start?: string
        }
        Update: {
          count?: number
          key?: string
          updated_at?: string
          window_start?: string
        }
        Relationships: []
      }
      recommended_returns: {
        Row: {
          appointment_id: string | null
          client_id: string
          created_at: string
          created_by: string | null
          id: string
          reason: string | null
          recommended_for: string
          shop_id: string
          status: string
          updated_at: string
        }
        Insert: {
          appointment_id?: string | null
          client_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          reason?: string | null
          recommended_for: string
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          appointment_id?: string | null
          client_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          reason?: string | null
          recommended_for?: string
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "recommended_returns_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recommended_returns_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recommended_returns_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recommended_returns_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recommended_returns_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recommended_returns_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recommended_returns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recommended_returns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recommended_returns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recommended_returns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recommended_returns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recommended_returns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      recovery_log: {
        Row: {
          appointment_id: string | null
          bucket: string
          channel: string
          client_id: string
          converted_at: string | null
          created_at: string
          days_inactive: number
          id: string
          message: string | null
          responded_at: string | null
          sent_at: string
          shop_id: string
          status: string
        }
        Insert: {
          appointment_id?: string | null
          bucket: string
          channel?: string
          client_id: string
          converted_at?: string | null
          created_at?: string
          days_inactive: number
          id?: string
          message?: string | null
          responded_at?: string | null
          sent_at?: string
          shop_id: string
          status?: string
        }
        Update: {
          appointment_id?: string | null
          bucket?: string
          channel?: string
          client_id?: string
          converted_at?: string | null
          created_at?: string
          days_inactive?: number
          id?: string
          message?: string | null
          responded_at?: string | null
          sent_at?: string
          shop_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "recovery_log_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recovery_log_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recovery_log_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recovery_log_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recovery_log_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recovery_log_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recovery_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recovery_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recovery_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recovery_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recovery_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recovery_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      referrals: {
        Row: {
          appointment_id: string | null
          code: string
          created_at: string
          expires_at: string | null
          id: string
          referred_client_id: string | null
          referrer_client_id: string
          reward_cashback_cents: number
          reward_points: number
          shop_id: string
          status: string
          updated_at: string
        }
        Insert: {
          appointment_id?: string | null
          code: string
          created_at?: string
          expires_at?: string | null
          id?: string
          referred_client_id?: string | null
          referrer_client_id: string
          reward_cashback_cents?: number
          reward_points?: number
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          appointment_id?: string | null
          code?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          referred_client_id?: string | null
          referrer_client_id?: string
          reward_cashback_cents?: number
          reward_points?: number
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "referrals_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_referred_client_id_fkey"
            columns: ["referred_client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referred_client_id_fkey"
            columns: ["referred_client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referred_client_id_fkey"
            columns: ["referred_client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_referred_client_id_fkey"
            columns: ["referred_client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referred_client_id_fkey"
            columns: ["referred_client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referrer_client_id_fkey"
            columns: ["referrer_client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referrer_client_id_fkey"
            columns: ["referrer_client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referrer_client_id_fkey"
            columns: ["referrer_client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_referrer_client_id_fkey"
            columns: ["referrer_client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referrer_client_id_fkey"
            columns: ["referrer_client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "referrals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "referrals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "referrals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "referrals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      review_notifications: {
        Row: {
          channel: string
          created_at: string
          id: string
          payload: Json | null
          reason: string | null
          recipient: string | null
          review_id: string
          shop_id: string
          status: string
        }
        Insert: {
          channel: string
          created_at?: string
          id?: string
          payload?: Json | null
          reason?: string | null
          recipient?: string | null
          review_id: string
          shop_id: string
          status: string
        }
        Update: {
          channel?: string
          created_at?: string
          id?: string
          payload?: Json | null
          reason?: string | null
          recipient?: string | null
          review_id?: string
          shop_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "review_notifications_review_id_fkey"
            columns: ["review_id"]
            referencedRelation: "shop_reviews"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_notifications_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "review_notifications_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "review_notifications_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "review_notifications_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_notifications_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "review_notifications_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      sales_hint_events: {
        Row: {
          applied: boolean
          confidence: number
          created_at: string
          customer_id: string | null
          event_name: string
          id: string
          opportunity_id: string | null
          opportunity_type: string
          score: number
          shop_id: string
          should_offer_now: boolean
          skipped_reason: string | null
          source: string
          suggested_moment: string
          thread_id: string | null
        }
        Insert: {
          applied?: boolean
          confidence?: number
          created_at?: string
          customer_id?: string | null
          event_name: string
          id?: string
          opportunity_id?: string | null
          opportunity_type: string
          score?: number
          shop_id: string
          should_offer_now?: boolean
          skipped_reason?: string | null
          source?: string
          suggested_moment: string
          thread_id?: string | null
        }
        Update: {
          applied?: boolean
          confidence?: number
          created_at?: string
          customer_id?: string | null
          event_name?: string
          id?: string
          opportunity_id?: string | null
          opportunity_type?: string
          score?: number
          shop_id?: string
          should_offer_now?: boolean
          skipped_reason?: string | null
          source?: string
          suggested_moment?: string
          thread_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sales_hint_events_opportunity_id_fkey"
            columns: ["opportunity_id"]
            referencedRelation: "sofia_opportunities"
            referencedColumns: ["id"]
          },
        ]
      }
      service_categories: {
        Row: {
          color: string | null
          created_at: string
          icon: string | null
          id: string
          name: string
          shop_id: string
          sort_order: number | null
          updated_at: string
        }
        Insert: {
          color?: string | null
          created_at?: string
          icon?: string | null
          id?: string
          name: string
          shop_id: string
          sort_order?: number | null
          updated_at?: string
        }
        Update: {
          color?: string | null
          created_at?: string
          icon?: string | null
          id?: string
          name?: string
          shop_id?: string
          sort_order?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_categories_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      service_consumption_templates: {
        Row: {
          active: boolean
          created_at: string
          expected_quantity: number
          id: string
          product_id: string
          service_id: string
          shop_id: string
          unit: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          expected_quantity: number
          id?: string
          product_id: string
          service_id: string
          shop_id: string
          unit?: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          expected_quantity?: number
          id?: string
          product_id?: string
          service_id?: string
          shop_id?: string
          unit?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_consumption_templates_product_id_fkey"
            columns: ["product_id"]
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_product_id_fkey"
            columns: ["product_id"]
            referencedRelation: "v_low_stock"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "service_consumption_templates_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_consumption_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_consumption_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_consumption_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_consumption_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      service_packages: {
        Row: {
          active: boolean
          created_at: string
          description: string | null
          id: string
          name: string
          price_cents: number
          service_ids: string[]
          shop_id: string
          total_sessions: number
          updated_at: string
          validity_days: number | null
        }
        Insert: {
          active?: boolean
          created_at?: string
          description?: string | null
          id?: string
          name: string
          price_cents?: number
          service_ids?: string[]
          shop_id: string
          total_sessions?: number
          updated_at?: string
          validity_days?: number | null
        }
        Update: {
          active?: boolean
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          price_cents?: number
          service_ids?: string[]
          shop_id?: string
          total_sessions?: number
          updated_at?: string
          validity_days?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "service_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_packages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      services: {
        Row: {
          active: boolean
          buffer_minutes: number
          category: string | null
          commission_pct: number | null
          created_at: string
          duration_minutes: number
          id: string
          name: string
          price: number
          public_visible: boolean
          shop_id: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          buffer_minutes?: number
          category?: string | null
          commission_pct?: number | null
          created_at?: string
          duration_minutes?: number
          id?: string
          name: string
          price?: number
          public_visible?: boolean
          shop_id: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          buffer_minutes?: number
          category?: string | null
          commission_pct?: number | null
          created_at?: string
          duration_minutes?: number
          id?: string
          name?: string
          price?: number
          public_visible?: boolean
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_claim_invites: {
        Row: {
          created_at: string
          created_by: string | null
          expires_at: string
          id: string
          sent_to: string | null
          shop_id: string
          status: string
          token_hash: string
          updated_at: string
          used_at: string | null
          used_by: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          expires_at: string
          id?: string
          sent_to?: string | null
          shop_id: string
          status?: string
          token_hash: string
          updated_at?: string
          used_at?: string | null
          used_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          expires_at?: string
          id?: string
          sent_to?: string | null
          shop_id?: string
          status?: string
          token_hash?: string
          updated_at?: string
          used_at?: string | null
          used_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "shop_claim_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_claim_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_claim_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_claim_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_claim_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_claim_invites_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_members: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["member_role"]
          shop_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["member_role"]
          shop_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["member_role"]
          shop_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_members_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_news: {
        Row: {
          active: boolean
          body: string | null
          created_at: string
          expires_at: string | null
          id: string
          image_url: string | null
          published_at: string | null
          shop_id: string
          title: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          body?: string | null
          created_at?: string
          expires_at?: string | null
          id?: string
          image_url?: string | null
          published_at?: string | null
          shop_id: string
          title: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          body?: string | null
          created_at?: string
          expires_at?: string | null
          id?: string
          image_url?: string | null
          published_at?: string | null
          shop_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_news_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_news_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_news_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_news_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_news_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_news_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_onboarding_state: {
        Row: {
          completed_at: string | null
          completed_steps: Json
          created_at: string
          current_step: string
          integrations_state: Json
          shop_id: string
          updated_at: string
        }
        Insert: {
          completed_at?: string | null
          completed_steps?: Json
          created_at?: string
          current_step?: string
          integrations_state?: Json
          shop_id: string
          updated_at?: string
        }
        Update: {
          completed_at?: string | null
          completed_steps?: Json
          created_at?: string
          current_step?: string
          integrations_state?: Json
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_onboarding_state_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_onboarding_state_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_onboarding_state_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_onboarding_state_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_onboarding_state_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_onboarding_state_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_photos: {
        Row: {
          caption: string | null
          category: string
          created_at: string
          id: string
          is_featured: boolean
          media_type: string
          shop_id: string
          sort_order: number
          storage_path: string | null
          updated_at: string
          url: string | null
        }
        Insert: {
          caption?: string | null
          category?: string
          created_at?: string
          id?: string
          is_featured?: boolean
          media_type?: string
          shop_id: string
          sort_order?: number
          storage_path?: string | null
          updated_at?: string
          url?: string | null
        }
        Update: {
          caption?: string | null
          category?: string
          created_at?: string
          id?: string
          is_featured?: boolean
          media_type?: string
          shop_id?: string
          sort_order?: number
          storage_path?: string | null
          updated_at?: string
          url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "shop_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_photos_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_portfolio: {
        Row: {
          after_path: string | null
          after_url: string
          before_path: string | null
          before_url: string
          created_at: string
          description: string | null
          id: string
          is_featured: boolean
          professional_id: string | null
          service_id: string | null
          shop_id: string
          sort_order: number
          title: string | null
          updated_at: string
        }
        Insert: {
          after_path?: string | null
          after_url: string
          before_path?: string | null
          before_url: string
          created_at?: string
          description?: string | null
          id?: string
          is_featured?: boolean
          professional_id?: string | null
          service_id?: string | null
          shop_id: string
          sort_order?: number
          title?: string | null
          updated_at?: string
        }
        Update: {
          after_path?: string | null
          after_url?: string
          before_path?: string | null
          before_url?: string
          created_at?: string
          description?: string | null
          id?: string
          is_featured?: boolean
          professional_id?: string | null
          service_id?: string | null
          shop_id?: string
          sort_order?: number
          title?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_portfolio_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "shop_portfolio_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_professional_id_fkey"
            columns: ["professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "marketplace_top_services"
            referencedColumns: ["service_id"]
          },
          {
            foreignKeyName: "shop_portfolio_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "public_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_service_id_fkey"
            columns: ["service_id"]
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_portfolio_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_portfolio_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_portfolio_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_portfolio_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_reviews: {
        Row: {
          author_name: string
          comment: string | null
          created_at: string
          customer_replied_at: string | null
          customer_reply: string | null
          id: string
          owner_replied_at: string | null
          owner_reply: string | null
          rating: number
          shop_id: string
          updated_at: string
          user_id: string | null
        }
        Insert: {
          author_name: string
          comment?: string | null
          created_at?: string
          customer_replied_at?: string | null
          customer_reply?: string | null
          id?: string
          owner_replied_at?: string | null
          owner_reply?: string | null
          rating: number
          shop_id: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          author_name?: string
          comment?: string | null
          created_at?: string
          customer_replied_at?: string | null
          customer_reply?: string | null
          id?: string
          owner_replied_at?: string | null
          owner_reply?: string | null
          rating?: number
          shop_id?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "shop_reviews_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_reviews_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_reviews_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_reviews_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_reviews_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_reviews_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_secrets: {
        Row: {
          ai_system_prompt: string | null
          created_at: string
          evolution_webhook_secret: string | null
          shop_id: string
          updated_at: string
        }
        Insert: {
          ai_system_prompt?: string | null
          created_at?: string
          evolution_webhook_secret?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          ai_system_prompt?: string | null
          created_at?: string
          evolution_webhook_secret?: string | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_secrets_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_secrets_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_secrets_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_secrets_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_secrets_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_secrets_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shops: {
        Row: {
          active_whatsapp_provider: string | null
          address: string | null
          ai_auto_reply_enabled: boolean
          ai_monthly_limit: number | null
          ai_paused_until: string | null
          ai_plan: string | null
          ai_resume_minutes: number
          ai_voice_enabled: boolean
          ai_voice_id: string
          ai_voice_mode: string
          ai_voice_profile: string
          ai_voice_provider: string
          amenities: Json
          automations: Json
          bookings_enabled: boolean
          branding: Json | null
          business_hours: Json | null
          business_type: string
          cashback_pct: number
          city: string | null
          claim_status: string
          claimed_at: string | null
          cnpj: string | null
          cover_url: string | null
          created_at: string
          description: string | null
          email: string | null
          facebook_url: string | null
          has_real_photos: boolean
          id: string
          import_id: string | null
          instagram_url: string | null
          latitude: number | null
          legal_name: string | null
          logo_url: string | null
          longitude: number | null
          marketplace_premium: boolean
          marketplace_premium_until: string | null
          marketplace_visible: boolean
          mp_preapproval_id: string | null
          name: string
          needs_owner_review: boolean
          neighborhood: string | null
          onboarding_completed_at: string | null
          owner_id: string
          payment_methods: string[]
          phone: string | null
          photo_status: string
          plan: string
          plan_cycle: string | null
          plan_expires_at: string | null
          plan_status: string
          ramos: string[]
          primary_color: string | null
          primary_image_type: string
          public_domain: string | null
          rating: number | null
          slug: string
          source: string | null
          source_platform: string | null
          source_url: string | null
          state: string | null
          tiktok_url: string | null
          timezone: string
          trial_ends_at: string | null
          updated_at: string
          website_url: string | null
          whatsapp: string | null
          whatsapp_instance: string | null
          whatsapp_instance_name: string | null
          whatsapp_status: string
          zip: string | null
        }
        Insert: {
          active_whatsapp_provider?: string | null
          address?: string | null
          ai_auto_reply_enabled?: boolean
          ai_monthly_limit?: number | null
          ai_paused_until?: string | null
          ai_plan?: string | null
          ai_resume_minutes?: number
          ai_voice_enabled?: boolean
          ai_voice_id?: string
          ai_voice_mode?: string
          ai_voice_profile?: string
          ai_voice_provider?: string
          amenities?: Json
          automations?: Json
          bookings_enabled?: boolean
          branding?: Json | null
          business_hours?: Json | null
          business_type?: string
          cashback_pct?: number
          city?: string | null
          claim_status?: string
          claimed_at?: string | null
          cnpj?: string | null
          cover_url?: string | null
          created_at?: string
          description?: string | null
          email?: string | null
          facebook_url?: string | null
          has_real_photos?: boolean
          id?: string
          import_id?: string | null
          instagram_url?: string | null
          latitude?: number | null
          legal_name?: string | null
          logo_url?: string | null
          longitude?: number | null
          marketplace_premium?: boolean
          marketplace_premium_until?: string | null
          marketplace_visible?: boolean
          mp_preapproval_id?: string | null
          name: string
          needs_owner_review?: boolean
          neighborhood?: string | null
          onboarding_completed_at?: string | null
          owner_id: string
          payment_methods?: string[]
          phone?: string | null
          photo_status?: string
          plan?: string
          plan_cycle?: string | null
          plan_expires_at?: string | null
          plan_status?: string
          ramos?: string[]
          primary_color?: string | null
          primary_image_type?: string
          public_domain?: string | null
          rating?: number | null
          slug: string
          source?: string | null
          source_platform?: string | null
          source_url?: string | null
          state?: string | null
          tiktok_url?: string | null
          timezone?: string
          trial_ends_at?: string | null
          updated_at?: string
          website_url?: string | null
          whatsapp?: string | null
          whatsapp_instance?: string | null
          whatsapp_instance_name?: string | null
          whatsapp_status?: string
          zip?: string | null
        }
        Update: {
          active_whatsapp_provider?: string | null
          address?: string | null
          ai_auto_reply_enabled?: boolean
          ai_monthly_limit?: number | null
          ai_paused_until?: string | null
          ai_plan?: string | null
          ai_resume_minutes?: number
          ai_voice_enabled?: boolean
          ai_voice_id?: string
          ai_voice_mode?: string
          ai_voice_profile?: string
          ai_voice_provider?: string
          amenities?: Json
          automations?: Json
          bookings_enabled?: boolean
          branding?: Json | null
          business_hours?: Json | null
          business_type?: string
          cashback_pct?: number
          city?: string | null
          claim_status?: string
          claimed_at?: string | null
          cnpj?: string | null
          cover_url?: string | null
          created_at?: string
          description?: string | null
          email?: string | null
          facebook_url?: string | null
          has_real_photos?: boolean
          id?: string
          import_id?: string | null
          instagram_url?: string | null
          latitude?: number | null
          legal_name?: string | null
          logo_url?: string | null
          longitude?: number | null
          marketplace_premium?: boolean
          marketplace_premium_until?: string | null
          marketplace_visible?: boolean
          mp_preapproval_id?: string | null
          name?: string
          needs_owner_review?: boolean
          neighborhood?: string | null
          onboarding_completed_at?: string | null
          owner_id?: string
          payment_methods?: string[]
          phone?: string | null
          photo_status?: string
          plan?: string
          plan_cycle?: string | null
          plan_expires_at?: string | null
          plan_status?: string
          ramos?: string[]
          primary_color?: string | null
          primary_image_type?: string
          public_domain?: string | null
          rating?: number | null
          slug?: string
          source?: string | null
          source_platform?: string | null
          source_url?: string | null
          state?: string | null
          tiktok_url?: string | null
          timezone?: string
          trial_ends_at?: string | null
          updated_at?: string
          website_url?: string | null
          whatsapp?: string | null
          whatsapp_instance?: string | null
          whatsapp_instance_name?: string | null
          whatsapp_status?: string
          zip?: string | null
        }
        Relationships: []
      }
      sofia_action_recommendations: {
        Row: {
          action_type: string
          churn_risk: string | null
          confidence: number
          created_at: string
          customer_id: string | null
          expires_at: string | null
          id: string
          priority: string
          recommendation_reason: string | null
          relationship_score: number | null
          requires_human: boolean
          reviewed_at: string | null
          reviewed_by: string | null
          reviewed_reason_code: string | null
          reviewed_source: string | null
          shop_id: string
          should_recommend: boolean
          source: string
          status: string
          suggested_timing: string | null
          thread_id: string | null
          updated_at: string
          urgency: string | null
        }
        Insert: {
          action_type: string
          churn_risk?: string | null
          confidence: number
          created_at?: string
          customer_id?: string | null
          expires_at?: string | null
          id?: string
          priority: string
          recommendation_reason?: string | null
          relationship_score?: number | null
          requires_human?: boolean
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewed_reason_code?: string | null
          reviewed_source?: string | null
          shop_id: string
          should_recommend?: boolean
          source?: string
          status?: string
          suggested_timing?: string | null
          thread_id?: string | null
          updated_at?: string
          urgency?: string | null
        }
        Update: {
          action_type?: string
          churn_risk?: string | null
          confidence?: number
          created_at?: string
          customer_id?: string | null
          expires_at?: string | null
          id?: string
          priority?: string
          recommendation_reason?: string | null
          relationship_score?: number | null
          requires_human?: boolean
          reviewed_at?: string | null
          reviewed_by?: string | null
          reviewed_reason_code?: string | null
          reviewed_source?: string | null
          shop_id?: string
          should_recommend?: boolean
          source?: string
          status?: string
          suggested_timing?: string | null
          thread_id?: string | null
          updated_at?: string
          urgency?: string | null
        }
        Relationships: []
      }
      sofia_action_review_log: {
        Row: {
          created_at: string
          duration_since_recommended_ms: number | null
          id: string
          new_status: string
          previous_status: string
          reason_code: string | null
          recommendation_id: string
          review_source: string
          reviewed_at: string
          reviewed_by: string | null
          shop_id: string
        }
        Insert: {
          created_at?: string
          duration_since_recommended_ms?: number | null
          id?: string
          new_status: string
          previous_status: string
          reason_code?: string | null
          recommendation_id: string
          review_source?: string
          reviewed_at?: string
          reviewed_by?: string | null
          shop_id: string
        }
        Update: {
          created_at?: string
          duration_since_recommended_ms?: number | null
          id?: string
          new_status?: string
          previous_status?: string
          reason_code?: string | null
          recommendation_id?: string
          review_source?: string
          reviewed_at?: string
          reviewed_by?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sofia_action_review_log_recommendation_id_fkey"
            columns: ["recommendation_id"]
            referencedRelation: "sofia_action_recommendations"
            referencedColumns: ["id"]
          },
        ]
      }
      sofia_actions: {
        Row: {
          appointment_id: string | null
          created_at: string
          created_by: string | null
          customer_id: string | null
          executed_at: string | null
          id: string
          kind: string
          payload: Json
          result: Json | null
          shop_id: string
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          appointment_id?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          executed_at?: string | null
          id?: string
          kind: string
          payload?: Json
          result?: Json | null
          shop_id: string
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          appointment_id?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          executed_at?: string | null
          id?: string
          kind?: string
          payload?: Json
          result?: Json | null
          shop_id?: string
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sofia_actions_appointment_id_fkey"
            columns: ["appointment_id"]
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_actions_customer_id_fkey"
            columns: ["customer_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "sofia_actions_customer_id_fkey"
            columns: ["customer_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "sofia_actions_customer_id_fkey"
            columns: ["customer_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_actions_customer_id_fkey"
            columns: ["customer_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "sofia_actions_customer_id_fkey"
            columns: ["customer_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "sofia_actions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_actions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_actions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_actions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_actions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_actions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      sofia_audit_log: {
        Row: {
          action: string
          created_at: string
          error_message: string | null
          id: string
          params: Json
          persona: string
          result: Json | null
          shop_id: string | null
          status: string
          thread_id: string | null
          user_id: string | null
        }
        Insert: {
          action: string
          created_at?: string
          error_message?: string | null
          id?: string
          params?: Json
          persona?: string
          result?: Json | null
          shop_id?: string | null
          status?: string
          thread_id?: string | null
          user_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          error_message?: string | null
          id?: string
          params?: Json
          persona?: string
          result?: Json | null
          shop_id?: string | null
          status?: string
          thread_id?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sofia_audit_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_audit_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_audit_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_audit_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_audit_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_audit_log_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_audit_log_thread_id_fkey"
            columns: ["thread_id"]
            referencedRelation: "sofia_threads"
            referencedColumns: ["id"]
          },
        ]
      }
      sofia_customer_profiles: {
        Row: {
          appointment_frequency: number | null
          average_days_between_visits: number | null
          confidence: number
          created_at: string
          customer_id: string
          customer_type: string | null
          estimated_ltv_band: string | null
          first_visit: boolean
          id: string
          loyalty_member: boolean
          preferred_professional_id: string | null
          preferred_service_id: string | null
          recommendation_profile: string | null
          returning_customer: boolean
          sales_profile: string | null
          shop_id: string
          source: string
          updated_at: string
          vip: boolean
          vip_candidate: boolean
        }
        Insert: {
          appointment_frequency?: number | null
          average_days_between_visits?: number | null
          confidence?: number
          created_at?: string
          customer_id: string
          customer_type?: string | null
          estimated_ltv_band?: string | null
          first_visit?: boolean
          id?: string
          loyalty_member?: boolean
          preferred_professional_id?: string | null
          preferred_service_id?: string | null
          recommendation_profile?: string | null
          returning_customer?: boolean
          sales_profile?: string | null
          shop_id: string
          source?: string
          updated_at?: string
          vip?: boolean
          vip_candidate?: boolean
        }
        Update: {
          appointment_frequency?: number | null
          average_days_between_visits?: number | null
          confidence?: number
          created_at?: string
          customer_id?: string
          customer_type?: string | null
          estimated_ltv_band?: string | null
          first_visit?: boolean
          id?: string
          loyalty_member?: boolean
          preferred_professional_id?: string | null
          preferred_service_id?: string | null
          recommendation_profile?: string | null
          returning_customer?: boolean
          sales_profile?: string | null
          shop_id?: string
          source?: string
          updated_at?: string
          vip?: boolean
          vip_candidate?: boolean
        }
        Relationships: []
      }
      sofia_global_config: {
        Row: {
          behavior: string | null
          company_context: string | null
          created_at: string
          persona: string | null
          rules: string | null
          shop_id: string
          system_prompt: string | null
          tone: string | null
          updated_at: string
        }
        Insert: {
          behavior?: string | null
          company_context?: string | null
          created_at?: string
          persona?: string | null
          rules?: string | null
          shop_id: string
          system_prompt?: string | null
          tone?: string | null
          updated_at?: string
        }
        Update: {
          behavior?: string | null
          company_context?: string | null
          created_at?: string
          persona?: string | null
          rules?: string | null
          shop_id?: string
          system_prompt?: string | null
          tone?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sofia_global_config_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_global_config_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_global_config_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_global_config_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_global_config_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_global_config_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      sofia_manager_snapshots: {
        Row: {
          ai_score: number | null
          alerts_count: number | null
          booking_score: number | null
          cache_score: number | null
          concierge_score: number | null
          conversation_score: number | null
          created_at: string
          generated_at: string | null
          id: string
          manager_version: string | null
          overall_score: number
          overall_status: string
          pending_reviews: number | null
          recommendations_pending: number | null
          relationship_score: number | null
          sales_score: number | null
          shop_id: string
        }
        Insert: {
          ai_score?: number | null
          alerts_count?: number | null
          booking_score?: number | null
          cache_score?: number | null
          concierge_score?: number | null
          conversation_score?: number | null
          created_at?: string
          generated_at?: string | null
          id?: string
          manager_version?: string | null
          overall_score: number
          overall_status: string
          pending_reviews?: number | null
          recommendations_pending?: number | null
          relationship_score?: number | null
          sales_score?: number | null
          shop_id: string
        }
        Update: {
          ai_score?: number | null
          alerts_count?: number | null
          booking_score?: number | null
          cache_score?: number | null
          concierge_score?: number | null
          conversation_score?: number | null
          created_at?: string
          generated_at?: string | null
          id?: string
          manager_version?: string | null
          overall_score?: number
          overall_status?: string
          pending_reviews?: number | null
          recommendations_pending?: number | null
          relationship_score?: number | null
          sales_score?: number | null
          shop_id?: string
        }
        Relationships: []
      }
      sofia_messages: {
        Row: {
          created_at: string
          id: string
          parts: Json
          role: string
          thread_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          parts?: Json
          role: string
          thread_id: string
        }
        Update: {
          created_at?: string
          id?: string
          parts?: Json
          role?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sofia_messages_thread_id_fkey"
            columns: ["thread_id"]
            referencedRelation: "sofia_threads"
            referencedColumns: ["id"]
          },
        ]
      }
      sofia_opportunities: {
        Row: {
          band: string
          confidence: number
          created_at: string
          customer_id: string | null
          detected_from: string[]
          id: string
          opportunity_type: string
          priority: string | null
          reason_code: string | null
          score: number
          shop_id: string
          source: string
          status: string
          thread_id: string | null
          updated_at: string
        }
        Insert: {
          band: string
          confidence?: number
          created_at?: string
          customer_id?: string | null
          detected_from?: string[]
          id?: string
          opportunity_type: string
          priority?: string | null
          reason_code?: string | null
          score?: number
          shop_id: string
          source?: string
          status?: string
          thread_id?: string | null
          updated_at?: string
        }
        Update: {
          band?: string
          confidence?: number
          created_at?: string
          customer_id?: string | null
          detected_from?: string[]
          id?: string
          opportunity_type?: string
          priority?: string | null
          reason_code?: string | null
          score?: number
          shop_id?: string
          source?: string
          status?: string
          thread_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      sofia_quality_events: {
        Row: {
          conversation_steps: number | null
          created_at: string
          estimated_turns_saved: number
          event_name: string
          experiment_group: string | null
          guidance_used: boolean
          hints_consumed: number
          id: string
          intent: string | null
          journey_stage: string | null
          persona: string | null
          quality_band: string | null
          repeated_questions_avoided: number
          repeated_questions_detected: number
          score: number | null
          shop_id: string
          source: string | null
          thread_id: string | null
          unnecessary_questions: number
          user_id: string | null
        }
        Insert: {
          conversation_steps?: number | null
          created_at?: string
          estimated_turns_saved?: number
          event_name: string
          experiment_group?: string | null
          guidance_used?: boolean
          hints_consumed?: number
          id?: string
          intent?: string | null
          journey_stage?: string | null
          persona?: string | null
          quality_band?: string | null
          repeated_questions_avoided?: number
          repeated_questions_detected?: number
          score?: number | null
          shop_id: string
          source?: string | null
          thread_id?: string | null
          unnecessary_questions?: number
          user_id?: string | null
        }
        Update: {
          conversation_steps?: number | null
          created_at?: string
          estimated_turns_saved?: number
          event_name?: string
          experiment_group?: string | null
          guidance_used?: boolean
          hints_consumed?: number
          id?: string
          intent?: string | null
          journey_stage?: string | null
          persona?: string | null
          quality_band?: string | null
          repeated_questions_avoided?: number
          repeated_questions_detected?: number
          score?: number | null
          shop_id?: string
          source?: string | null
          thread_id?: string | null
          unnecessary_questions?: number
          user_id?: string | null
        }
        Relationships: []
      }
      sofia_relationship_health: {
        Row: {
          churn_risk: string | null
          confidence: number | null
          created_at: string
          customer_id: string
          engagement_level: string | null
          id: string
          inactivity_risk: string | null
          loyalty_strength: string | null
          recommendation: string | null
          recovery_priority: string | null
          recurrence_level: string | null
          relationship_band: string
          relationship_score: number
          shop_id: string
          source: string
          updated_at: string
        }
        Insert: {
          churn_risk?: string | null
          confidence?: number | null
          created_at?: string
          customer_id: string
          engagement_level?: string | null
          id?: string
          inactivity_risk?: string | null
          loyalty_strength?: string | null
          recommendation?: string | null
          recovery_priority?: string | null
          recurrence_level?: string | null
          relationship_band: string
          relationship_score: number
          shop_id: string
          source?: string
          updated_at?: string
        }
        Update: {
          churn_risk?: string | null
          confidence?: number | null
          created_at?: string
          customer_id?: string
          engagement_level?: string | null
          id?: string
          inactivity_risk?: string | null
          loyalty_strength?: string | null
          recommendation?: string | null
          recovery_priority?: string | null
          recurrence_level?: string | null
          relationship_band?: string
          relationship_score?: number
          shop_id?: string
          source?: string
          updated_at?: string
        }
        Relationships: []
      }
      sofia_relationship_hint_events: {
        Row: {
          confidence: number
          created_at: string
          customer_id: string | null
          event_name: string
          hint_type: string
          id: string
          priority: string
          reason_code: string | null
          score: number
          shop_id: string
          should_act_now: boolean
          source: string
          suggested_moment: string
          thread_id: string | null
        }
        Insert: {
          confidence?: number
          created_at?: string
          customer_id?: string | null
          event_name: string
          hint_type: string
          id?: string
          priority: string
          reason_code?: string | null
          score?: number
          shop_id: string
          should_act_now?: boolean
          source?: string
          suggested_moment: string
          thread_id?: string | null
        }
        Update: {
          confidence?: number
          created_at?: string
          customer_id?: string | null
          event_name?: string
          hint_type?: string
          id?: string
          priority?: string
          reason_code?: string | null
          score?: number
          shop_id?: string
          should_act_now?: boolean
          source?: string
          suggested_moment?: string
          thread_id?: string | null
        }
        Relationships: []
      }
      sofia_return_drift_snapshots: {
        Row: {
          average_error_days: number | null
          by_urgency: Json
          computed_at: string
          confidence_accuracy: number | null
          created_at: string
          drift_score: number | null
          id: string
          median_error_days: number | null
          overdue_count: number
          prediction_accuracy: number | null
          prediction_count: number
          predictions_inside_window: number
          predictions_outside_window: number
          shop_id: string
          status: string
          window_days: number
        }
        Insert: {
          average_error_days?: number | null
          by_urgency?: Json
          computed_at?: string
          confidence_accuracy?: number | null
          created_at?: string
          drift_score?: number | null
          id?: string
          median_error_days?: number | null
          overdue_count?: number
          prediction_accuracy?: number | null
          prediction_count?: number
          predictions_inside_window?: number
          predictions_outside_window?: number
          shop_id: string
          status?: string
          window_days?: number
        }
        Update: {
          average_error_days?: number | null
          by_urgency?: Json
          computed_at?: string
          confidence_accuracy?: number | null
          created_at?: string
          drift_score?: number | null
          id?: string
          median_error_days?: number | null
          overdue_count?: number
          prediction_accuracy?: number | null
          prediction_count?: number
          predictions_inside_window?: number
          predictions_outside_window?: number
          shop_id?: string
          status?: string
          window_days?: number
        }
        Relationships: []
      }
      sofia_return_predictions: {
        Row: {
          created_at: string
          customer_id: string
          id: string
          overdue: boolean | null
          predicted_return_date: string
          prediction_confidence: number
          recommendation: string | null
          recurrence_pattern: string | null
          return_window_end: string | null
          return_window_start: string | null
          shop_id: string
          source: string
          urgency: string | null
        }
        Insert: {
          created_at?: string
          customer_id: string
          id?: string
          overdue?: boolean | null
          predicted_return_date: string
          prediction_confidence: number
          recommendation?: string | null
          recurrence_pattern?: string | null
          return_window_end?: string | null
          return_window_start?: string | null
          shop_id: string
          source?: string
          urgency?: string | null
        }
        Update: {
          created_at?: string
          customer_id?: string
          id?: string
          overdue?: boolean | null
          predicted_return_date?: string
          prediction_confidence?: number
          recommendation?: string | null
          recurrence_pattern?: string | null
          return_window_end?: string | null
          return_window_start?: string | null
          shop_id?: string
          source?: string
          urgency?: string | null
        }
        Relationships: []
      }
      sofia_threads: {
        Row: {
          created_at: string
          id: string
          persona: string
          shop_id: string | null
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          persona?: string
          shop_id?: string | null
          title?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          persona?: string
          shop_id?: string | null
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sofia_threads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_threads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_threads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_threads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_threads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_threads_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_movements: {
        Row: {
          comanda_id: string | null
          created_at: string
          created_by: string | null
          id: string
          idempotency_key: string | null
          kind: string
          product_id: string
          quantity: number
          reason: string | null
          shop_id: string
        }
        Insert: {
          comanda_id?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          idempotency_key?: string | null
          kind: string
          product_id: string
          quantity: number
          reason?: string | null
          shop_id: string
        }
        Update: {
          comanda_id?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          idempotency_key?: string | null
          kind?: string
          product_id?: string
          quantity?: number
          reason?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_movements_comanda_id_fkey"
            columns: ["comanda_id"]
            referencedRelation: "comandas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            referencedRelation: "v_low_stock"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stock_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stock_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stock_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stock_movements_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      stripe_subscriptions: {
        Row: {
          cancel_at_period_end: boolean | null
          created_at: string | null
          current_period_end: string | null
          current_period_start: string | null
          environment: string
          event_id: string | null
          id: string
          price_id: string
          product_id: string
          shop_id: string | null
          status: string
          stripe_customer_id: string
          stripe_subscription_id: string
          updated_at: string | null
          user_id: string
        }
        Insert: {
          cancel_at_period_end?: boolean | null
          created_at?: string | null
          current_period_end?: string | null
          current_period_start?: string | null
          environment?: string
          event_id?: string | null
          id?: string
          price_id: string
          product_id: string
          shop_id?: string | null
          status?: string
          stripe_customer_id: string
          stripe_subscription_id: string
          updated_at?: string | null
          user_id: string
        }
        Update: {
          cancel_at_period_end?: boolean | null
          created_at?: string | null
          current_period_end?: string | null
          current_period_start?: string | null
          environment?: string
          event_id?: string | null
          id?: string
          price_id?: string
          product_id?: string
          shop_id?: string | null
          status?: string
          stripe_customer_id?: string
          stripe_subscription_id?: string
          updated_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stripe_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stripe_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stripe_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stripe_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stripe_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stripe_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      subscription_overrides: {
        Row: {
          action: string
          active: boolean
          amount_cents: number
          created_at: string
          expires_at: string | null
          granted_at: string
          granted_by: string
          id: string
          metadata: Json
          new_plan: string
          old_plan: string | null
          reason: string | null
          shop_id: string
          source: string
          updated_at: string
        }
        Insert: {
          action: string
          active?: boolean
          amount_cents?: number
          created_at?: string
          expires_at?: string | null
          granted_at?: string
          granted_by: string
          id?: string
          metadata?: Json
          new_plan: string
          old_plan?: string | null
          reason?: string | null
          shop_id: string
          source: string
          updated_at?: string
        }
        Update: {
          action?: string
          active?: boolean
          amount_cents?: number
          created_at?: string
          expires_at?: string | null
          granted_at?: string
          granted_by?: string
          id?: string
          metadata?: Json
          new_plan?: string
          old_plan?: string | null
          reason?: string | null
          shop_id?: string
          source?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscription_overrides_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_overrides_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_overrides_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_overrides_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscription_overrides_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_overrides_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      subscription_plans: {
        Row: {
          active: boolean
          benefits: Json
          billing_cycle: string
          created_at: string
          description: string | null
          id: string
          name: string
          price_cents: number
          shop_id: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          benefits?: Json
          billing_cycle?: string
          created_at?: string
          description?: string | null
          id?: string
          name: string
          price_cents?: number
          shop_id: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          benefits?: Json
          billing_cycle?: string
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          price_cents?: number
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscription_plans_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_plans_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_plans_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_plans_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscription_plans_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_plans_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      subscriptions: {
        Row: {
          client_id: string
          created_at: string
          cycle: string
          id: string
          next_billing_at: string | null
          payment_provider: string
          plan_name: string
          price: number
          shop_id: string
          started_at: string
          status: string
          updated_at: string
        }
        Insert: {
          client_id: string
          created_at?: string
          cycle?: string
          id?: string
          next_billing_at?: string | null
          payment_provider?: string
          plan_name: string
          price?: number
          shop_id: string
          started_at?: string
          status?: string
          updated_at?: string
        }
        Update: {
          client_id?: string
          created_at?: string
          cycle?: string
          id?: string
          next_billing_at?: string | null
          payment_provider?: string
          plan_name?: string
          price?: number
          shop_id?: string
          started_at?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscriptions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "subscriptions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "subscriptions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscriptions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "subscriptions_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      suppliers: {
        Row: {
          active: boolean
          contact_name: string | null
          created_at: string
          document: string | null
          email: string | null
          id: string
          name: string
          notes: string | null
          phone: string | null
          shop_id: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          contact_name?: string | null
          created_at?: string
          document?: string | null
          email?: string | null
          id?: string
          name: string
          notes?: string | null
          phone?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          contact_name?: string | null
          created_at?: string
          document?: string | null
          email?: string | null
          id?: string
          name?: string
          notes?: string | null
          phone?: string | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      support_departments: {
        Row: {
          active: boolean
          color: string
          created_at: string
          id: string
          name: string
          shop_id: string
          updated_at: string
        }
        Insert: {
          active?: boolean
          color?: string
          created_at?: string
          id?: string
          name: string
          shop_id: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          color?: string
          created_at?: string
          id?: string
          name?: string
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "support_departments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "support_departments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "support_departments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "support_departments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_departments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "support_departments_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_credentials: {
        Row: {
          activated_at: string | null
          created_at: string
          disabled_at: string | null
          id: string
          key_name: string
          last_error: string | null
          provider: string
          rotated_at: string | null
          shop_id: string
          status: string
          updated_at: string
          validated_at: string | null
          vault_secret_id: string | null
        }
        Insert: {
          activated_at?: string | null
          created_at?: string
          disabled_at?: string | null
          id?: string
          key_name: string
          last_error?: string | null
          provider: string
          rotated_at?: string | null
          shop_id: string
          status?: string
          updated_at?: string
          validated_at?: string | null
          vault_secret_id?: string | null
        }
        Update: {
          activated_at?: string | null
          created_at?: string
          disabled_at?: string | null
          id?: string
          key_name?: string
          last_error?: string | null
          provider?: string
          rotated_at?: string | null
          shop_id?: string
          status?: string
          updated_at?: string
          validated_at?: string | null
          vault_secret_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tenant_credentials_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_credentials_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_credentials_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_credentials_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_credentials_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_credentials_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_payment_accounts: {
        Row: {
          card_enabled: boolean
          created_at: string
          deposit_type: string | null
          deposit_value: number | null
          pay_at_venue_enabled: boolean
          pix_enabled: boolean
          policy_type: string
          shop_id: string
          stripe_connected_account_id: string | null
          stripe_details_submitted_at: string | null
          stripe_onboarding_returned: boolean
          stripe_status: string
          updated_at: string
          woovi_status: string
          woovi_subaccount_id: string | null
        }
        Insert: {
          card_enabled?: boolean
          created_at?: string
          deposit_type?: string | null
          deposit_value?: number | null
          pay_at_venue_enabled?: boolean
          pix_enabled?: boolean
          policy_type?: string
          shop_id: string
          stripe_connected_account_id?: string | null
          stripe_details_submitted_at?: string | null
          stripe_onboarding_returned?: boolean
          stripe_status?: string
          updated_at?: string
          woovi_status?: string
          woovi_subaccount_id?: string | null
        }
        Update: {
          card_enabled?: boolean
          created_at?: string
          deposit_type?: string | null
          deposit_value?: number | null
          pay_at_venue_enabled?: boolean
          pix_enabled?: boolean
          policy_type?: string
          shop_id?: string
          stripe_connected_account_id?: string | null
          stripe_details_submitted_at?: string | null
          stripe_onboarding_returned?: boolean
          stripe_status?: string
          updated_at?: string
          woovi_status?: string
          woovi_subaccount_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tenant_payment_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_payment_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_payment_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_payment_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_payment_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_payment_accounts_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      user_messages: {
        Row: {
          audience: string
          body: string
          channel: string
          created_at: string
          id: string
          sent_at: string | null
          shop_id: string
          title: string
          updated_at: string
        }
        Insert: {
          audience?: string
          body: string
          channel?: string
          created_at?: string
          id?: string
          sent_at?: string | null
          shop_id: string
          title: string
          updated_at?: string
        }
        Update: {
          audience?: string
          body?: string
          channel?: string
          created_at?: string
          id?: string
          sent_at?: string | null
          shop_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "user_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "user_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "user_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "user_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      user_passkeys: {
        Row: {
          counter: number
          created_at: string
          credential_id: string
          device_name: string | null
          id: string
          last_used_at: string | null
          public_key: string
          transports: string[] | null
          user_id: string
        }
        Insert: {
          counter?: number
          created_at?: string
          credential_id: string
          device_name?: string | null
          id?: string
          last_used_at?: string | null
          public_key: string
          transports?: string[] | null
          user_id: string
        }
        Update: {
          counter?: number
          created_at?: string
          credential_id?: string
          device_name?: string | null
          id?: string
          last_used_at?: string | null
          public_key?: string
          transports?: string[] | null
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
          role: Database["public"]["Enums"]["app_role"]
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
      wa_otp_codes: {
        Row: {
          attempts: number
          code_hash: string
          consumed_at: string | null
          created_at: string
          expires_at: string
          id: string
          phone: string
        }
        Insert: {
          attempts?: number
          code_hash: string
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          id?: string
          phone: string
        }
        Update: {
          attempts?: number
          code_hash?: string
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          id?: string
          phone?: string
        }
        Relationships: []
      }
      webhook_events: {
        Row: {
          error: string | null
          external_event_id: string
          id: string
          payload: Json | null
          processed_at: string | null
          provider: string
          received_at: string
          shop_id: string | null
          status: string
        }
        Insert: {
          error?: string | null
          external_event_id: string
          id?: string
          payload?: Json | null
          processed_at?: string | null
          provider: string
          received_at?: string
          shop_id?: string | null
          status?: string
        }
        Update: {
          error?: string | null
          external_event_id?: string
          id?: string
          payload?: Json | null
          processed_at?: string | null
          provider?: string
          received_at?: string
          shop_id?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhook_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "webhook_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "webhook_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "webhook_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "webhook_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "webhook_events_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_audit_logs: {
        Row: {
          action: string
          created_at: string | null
          id: string
          metadata: Json | null
          provider: string
          shop_id: string
          user_id: string | null
        }
        Insert: {
          action: string
          created_at?: string | null
          id?: string
          metadata?: Json | null
          provider: string
          shop_id: string
          user_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string | null
          id?: string
          metadata?: Json | null
          provider?: string
          shop_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_auto_replies: {
        Row: {
          active: boolean
          created_at: string
          id: string
          match_type: string
          name: string
          priority: number
          response_body: string
          shop_id: string
          template_id: string | null
          trigger_keywords: string[]
          updated_at: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          match_type?: string
          name: string
          priority?: number
          response_body: string
          shop_id: string
          template_id?: string | null
          trigger_keywords?: string[]
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          match_type?: string
          name?: string
          priority?: number
          response_body?: string
          shop_id?: string
          template_id?: string | null
          trigger_keywords?: string[]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_auto_replies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_auto_replies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_auto_replies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_auto_replies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_auto_replies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_auto_replies_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_auto_replies_template_id_fkey"
            columns: ["template_id"]
            referencedRelation: "whatsapp_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_campaign_recipients: {
        Row: {
          campaign_id: string
          client_id: string | null
          created_at: string
          error: string | null
          id: string
          phone: string
          sent_at: string | null
          shop_id: string
          status: string
        }
        Insert: {
          campaign_id: string
          client_id?: string | null
          created_at?: string
          error?: string | null
          id?: string
          phone: string
          sent_at?: string | null
          shop_id: string
          status?: string
        }
        Update: {
          campaign_id?: string
          client_id?: string | null
          created_at?: string
          error?: string | null
          id?: string
          phone?: string
          sent_at?: string | null
          shop_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_campaign_recipients_campaign_id_fkey"
            columns: ["campaign_id"]
            referencedRelation: "whatsapp_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_campaigns: {
        Row: {
          completed_at: string | null
          created_at: string
          created_by: string | null
          failed_count: number
          id: string
          message: string
          name: string
          scheduled_at: string | null
          segment_filter: Json
          sent_count: number
          shop_id: string
          started_at: string | null
          status: string
          total_recipients: number
          updated_at: string
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          failed_count?: number
          id?: string
          message: string
          name: string
          scheduled_at?: string | null
          segment_filter?: Json
          sent_count?: number
          shop_id: string
          started_at?: string | null
          status?: string
          total_recipients?: number
          updated_at?: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          failed_count?: number
          id?: string
          message?: string
          name?: string
          scheduled_at?: string | null
          segment_filter?: Json
          sent_count?: number
          shop_id?: string
          started_at?: string | null
          status?: string
          total_recipients?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaigns_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_conversations: {
        Row: {
          ai_last_analyzed_at: string | null
          ai_memory_summary: string | null
          ai_paused_until: string | null
          ai_score: number | null
          ai_temperature: string | null
          ai_tier: string | null
          assigned_professional_id: string | null
          assigned_to: string | null
          client_id: string | null
          closed_at: string | null
          closed_by: string | null
          contact_name: string | null
          created_at: string
          department_id: string | null
          human_requested: boolean
          human_requested_at: string | null
          id: string
          last_message_at: string | null
          last_message_preview: string | null
          phone: string
          pipeline_status: string
          priority: string
          shop_id: string
          status: string
          tags: string[] | null
          unread_count: number
          updated_at: string
        }
        Insert: {
          ai_last_analyzed_at?: string | null
          ai_memory_summary?: string | null
          ai_paused_until?: string | null
          ai_score?: number | null
          ai_temperature?: string | null
          ai_tier?: string | null
          assigned_professional_id?: string | null
          assigned_to?: string | null
          client_id?: string | null
          closed_at?: string | null
          closed_by?: string | null
          contact_name?: string | null
          created_at?: string
          department_id?: string | null
          human_requested?: boolean
          human_requested_at?: string | null
          id?: string
          last_message_at?: string | null
          last_message_preview?: string | null
          phone: string
          pipeline_status?: string
          priority?: string
          shop_id: string
          status?: string
          tags?: string[] | null
          unread_count?: number
          updated_at?: string
        }
        Update: {
          ai_last_analyzed_at?: string | null
          ai_memory_summary?: string | null
          ai_paused_until?: string | null
          ai_score?: number | null
          ai_temperature?: string | null
          ai_tier?: string | null
          assigned_professional_id?: string | null
          assigned_to?: string | null
          client_id?: string | null
          closed_at?: string | null
          closed_by?: string | null
          contact_name?: string | null
          created_at?: string
          department_id?: string | null
          human_requested?: boolean
          human_requested_at?: string | null
          id?: string
          last_message_at?: string | null
          last_message_preview?: string | null
          phone?: string
          pipeline_status?: string
          priority?: string
          shop_id?: string
          status?: string
          tags?: string[] | null
          unread_count?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_conversations_assigned_professional_id_fkey"
            columns: ["assigned_professional_id"]
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_assigned_professional_id_fkey"
            columns: ["assigned_professional_id"]
            referencedRelation: "marketplace_top_professionals"
            referencedColumns: ["professional_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_assigned_professional_id_fkey"
            columns: ["assigned_professional_id"]
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_assigned_professional_id_fkey"
            columns: ["assigned_professional_id"]
            referencedRelation: "public_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_client_id_fkey"
            columns: ["client_id"]
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_department_id_fkey"
            columns: ["department_id"]
            referencedRelation: "support_departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_message_logs: {
        Row: {
          conversation_id: string | null
          created_at: string
          error: string | null
          external_id: string | null
          id: string
          kind: string
          level: string
          message_id: string | null
          payload: Json | null
          shop_id: string
          source: string
        }
        Insert: {
          conversation_id?: string | null
          created_at?: string
          error?: string | null
          external_id?: string | null
          id?: string
          kind: string
          level?: string
          message_id?: string | null
          payload?: Json | null
          shop_id: string
          source?: string
        }
        Update: {
          conversation_id?: string | null
          created_at?: string
          error?: string | null
          external_id?: string | null
          id?: string
          kind?: string
          level?: string
          message_id?: string | null
          payload?: Json | null
          shop_id?: string
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_message_logs_conversation_id_fkey"
            columns: ["conversation_id"]
            referencedRelation: "whatsapp_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_message_id_fkey"
            columns: ["message_id"]
            referencedRelation: "whatsapp_messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_messages: {
        Row: {
          body: string | null
          conversation_id: string
          created_at: string
          delivered_at: string | null
          direction: string
          error: string | null
          external_id: string | null
          id: string
          media_type: string | null
          media_url: string | null
          read_at: string | null
          sent_by: string | null
          shop_id: string
          status: string
          template_id: string | null
        }
        Insert: {
          body?: string | null
          conversation_id: string
          created_at?: string
          delivered_at?: string | null
          direction: string
          error?: string | null
          external_id?: string | null
          id?: string
          media_type?: string | null
          media_url?: string | null
          read_at?: string | null
          sent_by?: string | null
          shop_id: string
          status?: string
          template_id?: string | null
        }
        Update: {
          body?: string | null
          conversation_id?: string
          created_at?: string
          delivered_at?: string | null
          direction?: string
          error?: string | null
          external_id?: string | null
          id?: string
          media_type?: string | null
          media_url?: string | null
          read_at?: string | null
          sent_by?: string | null
          shop_id?: string
          status?: string
          template_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_messages_conversation_id_fkey"
            columns: ["conversation_id"]
            referencedRelation: "whatsapp_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_messages_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_templates: {
        Row: {
          active: boolean
          body: string
          category: string
          created_at: string
          id: string
          name: string
          shop_id: string
          updated_at: string
          variables: string[] | null
        }
        Insert: {
          active?: boolean
          body: string
          category?: string
          created_at?: string
          id?: string
          name: string
          shop_id: string
          updated_at?: string
          variables?: string[] | null
        }
        Update: {
          active?: boolean
          body?: string
          category?: string
          created_at?: string
          id?: string
          name?: string
          shop_id?: string
          updated_at?: string
          variables?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_templates_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      birthday_clients_today: {
        Row: {
          birthday: string | null
          client_id: string | null
          name: string | null
          phone: string | null
          shop_id: string | null
        }
        Insert: {
          birthday?: string | null
          client_id?: string | null
          name?: string | null
          phone?: string | null
          shop_id?: string | null
        }
        Update: {
          birthday?: string | null
          client_id?: string | null
          name?: string | null
          phone?: string | null
          shop_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      business_health_score: {
        Row: {
          active_clients_90d: number | null
          avg_rating: number | null
          completed_30d: number | null
          health_score: number | null
          name: string | null
          pros: number | null
          revenue_30d: number | null
          shop_id: string | null
        }
        Relationships: []
      }
      client_booked_professionals: {
        Row: {
          id: string | null
          name: string | null
          shop_id: string | null
        }
        Insert: {
          id?: string | null
          name?: string | null
          shop_id?: string | null
        }
        Update: {
          id?: string | null
          name?: string | null
          shop_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      client_booked_services: {
        Row: {
          id: string | null
          name: string | null
          shop_id: string | null
        }
        Insert: {
          id?: string | null
          name?: string | null
          shop_id?: string | null
        }
        Update: {
          id?: string | null
          name?: string | null
          shop_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      client_intelligence: {
        Row: {
          client_id: string | null
          last_visit: string | null
          ltv: number | null
          name: string | null
          phone: string | null
          reliability_score: number | null
          segment: string | null
          shop_id: string | null
          ticket_medio: number | null
          visits: number | null
        }
        Relationships: [
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_360: {
        Row: {
          appointments_total: number | null
          auth_user_id: string | null
          avg_review_rating: number | null
          client_id: string | null
          conversations_total: number | null
          email: string | null
          favorite_professional_id: string | null
          favorite_service_id: string | null
          last_message_at: string | null
          last_visit_at: string | null
          loyalty_cashback_cents: number | null
          loyalty_points: number | null
          name: string | null
          phone: string | null
          reliability_score: number | null
          shop_id: string | null
          total_canceled: number | null
          total_completed: number | null
          total_no_shows: number | null
        }
        Relationships: [
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_churn_score: {
        Row: {
          canceled: number | null
          churn_score: number | null
          client_id: string | null
          completed: number | null
          days_since_last: number | null
          last_visit: string | null
          name: string | null
          no_shows: number | null
          phone: string | null
          risk_bucket: string | null
          shop_id: string | null
          total_spent: number | null
        }
        Relationships: [
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_ranking: {
        Row: {
          activity_7d: number | null
          avg_rating: number | null
          bookings_30d: number | null
          city: string | null
          conversions_30d: number | null
          cover_url: string | null
          logo_url: string | null
          marketplace_premium: boolean | null
          name: string | null
          profile_completeness: number | null
          reviews_count: number | null
          score: number | null
          shop_id: string | null
          slug: string | null
          uf: string | null
          views_30d: number | null
        }
        Relationships: []
      }
      marketplace_shop_stats: {
        Row: {
          avg_rating: number | null
          reviews_count: number | null
          shop_id: string | null
          slug: string | null
        }
        Relationships: []
      }
      marketplace_shops: {
        Row: {
          address: string | null
          amenities: Json | null
          branding: Json | null
          business_hours: Json | null
          business_type: string | null
          city: string | null
          cover_url: string | null
          created_at: string | null
          facebook_url: string | null
          id: string | null
          instagram_url: string | null
          latitude: number | null
          logo_url: string | null
          longitude: number | null
          marketplace_premium: boolean | null
          name: string | null
          payment_methods: string[] | null
          phone: string | null
          primary_color: string | null
          public_domain: string | null
          slug: string | null
          state: string | null
          tiktok_url: string | null
          updated_at: string | null
          website_url: string | null
          whatsapp_status: string | null
          zip: string | null
        }
        Insert: {
          address?: string | null
          amenities?: Json | null
          branding?: Json | null
          business_hours?: Json | null
          business_type?: string | null
          city?: string | null
          cover_url?: string | null
          created_at?: string | null
          facebook_url?: string | null
          id?: string | null
          instagram_url?: string | null
          latitude?: number | null
          logo_url?: string | null
          longitude?: number | null
          marketplace_premium?: boolean | null
          name?: string | null
          payment_methods?: string[] | null
          phone?: string | null
          primary_color?: string | null
          public_domain?: string | null
          slug?: string | null
          state?: string | null
          tiktok_url?: string | null
          updated_at?: string | null
          website_url?: string | null
          whatsapp_status?: string | null
          zip?: string | null
        }
        Update: {
          address?: string | null
          amenities?: Json | null
          branding?: Json | null
          business_hours?: Json | null
          business_type?: string | null
          city?: string | null
          cover_url?: string | null
          created_at?: string | null
          facebook_url?: string | null
          id?: string | null
          instagram_url?: string | null
          latitude?: number | null
          logo_url?: string | null
          longitude?: number | null
          marketplace_premium?: boolean | null
          name?: string | null
          payment_methods?: string[] | null
          phone?: string | null
          primary_color?: string | null
          public_domain?: string | null
          slug?: string | null
          state?: string | null
          tiktok_url?: string | null
          updated_at?: string | null
          website_url?: string | null
          whatsapp_status?: string | null
          zip?: string | null
        }
        Relationships: []
      }
      marketplace_top_professionals: {
        Row: {
          bookings_count: number | null
          name: string | null
          photo_url: string | null
          professional_id: string | null
          shop_id: string | null
          specialty: string | null
        }
        Relationships: [
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_top_services: {
        Row: {
          bookings_count: number | null
          category: string | null
          duration_minutes: number | null
          name: string | null
          price: number | null
          service_id: string | null
          shop_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      public_professionals: {
        Row: {
          active: boolean | null
          created_at: string | null
          id: string | null
          name: string | null
          photo_url: string | null
          shop_id: string | null
          specialty: string | null
          updated_at: string | null
        }
        Relationships: [
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      public_services: {
        Row: {
          active: boolean | null
          category: string | null
          created_at: string | null
          duration_minutes: number | null
          id: string | null
          name: string | null
          price: number | null
          shop_id: string | null
          updated_at: string | null
        }
        Relationships: [
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_public_kpis: {
        Row: {
          active_professionals: number | null
          appointments_completed: number | null
          avg_rating: number | null
          clients_served: number | null
          reviews_count: number | null
          shop_id: string | null
          slug: string | null
          years_in_business: number | null
        }
        Insert: {
          active_professionals?: never
          appointments_completed?: never
          avg_rating?: never
          clients_served?: never
          reviews_count?: never
          shop_id?: string | null
          slug?: string | null
          years_in_business?: never
        }
        Update: {
          active_professionals?: never
          appointments_completed?: never
          avg_rating?: never
          clients_served?: never
          reviews_count?: never
          shop_id?: string | null
          slug?: string | null
          years_in_business?: never
        }
        Relationships: []
      }
      v_low_stock: {
        Row: {
          alert_level: string | null
          id: string | null
          min_stock: number | null
          name: string | null
          shop_id: string | null
          stock_qty: number | null
        }
        Insert: {
          alert_level?: never
          id?: string | null
          min_stock?: number | null
          name?: string | null
          shop_id?: string | null
          stock_qty?: number | null
        }
        Update: {
          alert_level?: never
          id?: string | null
          min_stock?: number | null
          name?: string | null
          shop_id?: string | null
          stock_qty?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shop_stats"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "marketplace_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shop_public_kpis"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      apply_consumption_for_appointment: {
        Args: { _appointment_id: string }
        Returns: {
          consumptions_created: number
          stock_movements_created: number
        }[]
      }
      assume_conversation: {
        Args: { _conversation_id: string }
        Returns: undefined
      }
      auto_resume_sofia_conversations: { Args: never; Returns: number }
      book_appointment_admin: {
        Args: {
          _client_id: string
          _ends_at: string
          _notes?: string
          _price: number
          _professional_id: string
          _service_id: string
          _shop_id: string
          _starts_at: string
        }
        Returns: {
          appointment_id: string
          error: string
          ok: boolean
        }[]
      }
      book_appointment_any_professional: {
        Args: {
          _client_id: string
          _ends_at: string
          _notes?: string
          _price: number
          _service_id: string
          _shop_id: string
          _starts_at: string
        }
        Returns: {
          appointment_id: string
          error: string
          ok: boolean
          professional_id: string
        }[]
      }
      book_appointment_any_professional_admin: {
        Args: {
          _client_id: string
          _ends_at: string
          _notes?: string
          _price: number
          _service_id: string
          _shop_id: string
          _starts_at: string
        }
        Returns: {
          appointment_id: string
          error: string
          ok: boolean
          professional_id: string
        }[]
      }
      book_appointment_guest: {
        Args: {
          _ends_at: string
          _guest_email?: string
          _guest_name: string
          _guest_phone: string
          _idempotency_key?: string
          _notes?: string
          _professional_id: string
          _service_id: string
          _shop_id: string
          _starts_at: string
        }
        Returns: {
          appointment_id: string
          client_id: string
          error: string
          ok: boolean
        }[]
      }
      book_appointment_safe: {
        Args: {
          _client_id: string
          _ends_at: string
          _notes?: string
          _price: number
          _professional_id: string
          _service_id: string
          _shop_id: string
          _starts_at: string
        }
        Returns: {
          appointment_id: string
          error: string
          ok: boolean
        }[]
      }
      caller_belongs_to_shop: { Args: { _shop_id: string }; Returns: boolean }
      caller_can_see_professional: {
        Args: { _professional_id: string }
        Returns: boolean
      }
      caller_owns_professional_calendar: {
        Args: { _professional_id: string }
        Returns: boolean
      }
      caller_was_served_by_shop: {
        Args: { _shop_id: string }
        Returns: boolean
      }
      cancel_appointment: {
        Args: { _appointment_id: string; _reason?: string }
        Returns: {
          error: string
          ok: boolean
        }[]
      }
      check_appointment_conflict: {
        Args: {
          _ends_at: string
          _exclude_id?: string
          _professional_id: string
          _starts_at: string
        }
        Returns: boolean
      }
      check_idempotency: {
        Args: {
          p_key: string
          p_operation: string
          p_request_hash?: string
          p_tenant_id: string
        }
        Returns: {
          id: string
          is_replay: boolean
          response: Json
          status_code: number
        }[]
      }
      check_slot_conflict: {
        Args: {
          _ends_at: string
          _exclude_appt?: string
          _professional_id: string
          _shop_id: string
          _starts_at: string
        }
        Returns: boolean
      }
      cleanup_expired_appointment_holds: { Args: never; Returns: number }
      cleanup_idempotency_records: { Args: never; Returns: number }
      cleanup_sales_hint_events: {
        Args: { retention_days?: number }
        Returns: number
      }
      cleanup_sofia_action_recommendations: {
        Args: { retention_days?: number }
        Returns: number
      }
      cleanup_sofia_audit_log: {
        Args: { retention_days?: number }
        Returns: number
      }
      cleanup_sofia_customer_profiles: { Args: never; Returns: number }
      cleanup_sofia_manager_snapshots: {
        Args: { retention_days?: number }
        Returns: number
      }
      cleanup_sofia_opportunities: {
        Args: { retention_days?: number }
        Returns: number
      }
      cleanup_sofia_quality_events: {
        Args: { retention_days?: number }
        Returns: number
      }
      cleanup_sofia_relationship_health: {
        Args: { retention_days?: number }
        Returns: number
      }
      cleanup_sofia_relationship_hint_events: {
        Args: { retention_days?: number }
        Returns: number
      }
      cleanup_sofia_return_drift_snapshots: {
        Args: { _retain_days?: number }
        Returns: number
      }
      cleanup_sofia_return_predictions: {
        Args: { retention_days?: number }
        Returns: number
      }
      client_names_for_my_appointments: {
        Args: { _client_ids: string[] }
        Returns: {
          id: string
          name: string
        }[]
      }
      confirm_appointment: { Args: { p_appointment_id: string }; Returns: Json }
      consume_package_session: {
        Args: { _client_package_id: string }
        Returns: {
          error: string
          ok: boolean
          sessions_left: number
        }[]
      }
      brizu_criar_empresa: {
        Args: { _name: string; _phone?: string; _ramos: string[]; _slug: string }
        Returns: string
      }
      create_shop_with_owner: {
        Args: { _name: string; _phone?: string; _slug: string }
        Returns: string
      }
      eh_cliente_do_usuario: { Args: { _client_id: string }; Returns: boolean }
      emit_domain_event: {
        Args: {
          p_aggregate_id: string
          p_aggregate_type: string
          p_correlation_id?: string
          p_event_type: Database["public"]["Enums"]["domain_event_type"]
          p_idempotency_key?: string
          p_payload?: Json
          p_request_id?: string
          p_source?: string
          p_tenant_id: string
        }
        Returns: string
      }
      ensure_shop_defaults: { Args: { _shop_id: string }; Returns: Json }
      expire_shop_claim_invites: { Args: never; Returns: number }
      get_effective_plan: {
        Args: { _shop_id: string }
        Returns: {
          expires_at: string
          is_override: boolean
          plan: string
          source: string
        }[]
      }
      get_my_shop_id: { Args: never; Returns: string }
      get_outbox_stats: {
        Args: { p_tenant_id?: string }
        Returns: {
          dead_letter: number
          failed: number
          pending: number
          processing: number
        }[]
      }
      get_primary_role: {
        Args: { _user_id: string }
        Returns: Database["public"]["Enums"]["app_role"]
      }
      get_shop_sensitive_settings: {
        Args: { _shop_id: string }
        Returns: {
          cnpj: string
          email: string
          id: string
          legal_name: string
          mp_preapproval_id: string
          whatsapp_instance: string
          whatsapp_instance_name: string
        }[]
      }
      has_active_plan: {
        Args: { check_env?: string; user_uuid: string }
        Returns: boolean
      }
      has_active_plan_any: {
        Args: { check_env?: string; user_uuid: string }
        Returns: boolean
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      hold_slot: {
        Args: {
          _client_id: string
          _ends_at: string
          _professional_id: string
          _service_id: string
          _shop_id: string
          _starts_at: string
          _ttl_seconds?: number
        }
        Returns: {
          error: string
          expires_at: string
          hold_id: string
          ok: boolean
        }[]
      }
      increment_blog_post_views: { Args: { _slug: string }; Returns: undefined }
      increment_blog_view: { Args: { _post_id: string }; Returns: undefined }
      increment_sync_version: {
        Args: { p_professional_id: string }
        Returns: number
      }
      is_shop_member:
        | { Args: { _shop_id: string }; Returns: boolean }
        | { Args: { _shop_id: string; _user_id: string }; Returns: boolean }
      is_shop_owner: {
        Args: { _shop_id: string; _user_id: string }
        Returns: boolean
      }
      is_shop_primary_owner: {
        Args: { _shop_id: string; _user_id: string }
        Returns: boolean
      }
      is_shop_staff: {
        Args: { _shop_id: string; _user_id: string }
        Returns: boolean
      }
      is_super_admin: { Args: { _user_id: string }; Returns: boolean }
      link_clients_to_auth_user: {
        Args: { _email: string; _phone: string; _user_id: string }
        Returns: number
      }
      link_current_auth_user_clients: { Args: never; Returns: number }
      link_my_client_records: { Args: never; Returns: number }
      list_professionals_admin: {
        Args: { _shop_id: string }
        Returns: {
          active: boolean
          commission_pct: number
          created_at: string
          id: string
          name: string
          photo_url: string | null
          shop_id: string
          specialty: string | null
          updated_at: string
          user_id: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "professionals"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      list_services_admin: {
        Args: { _shop_id: string }
        Returns: {
          active: boolean
          buffer_minutes: number
          category: string | null
          commission_pct: number | null
          created_at: string
          duration_minutes: number
          id: string
          name: string
          price: number
          public_visible: boolean
          shop_id: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "services"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      lookup_referral_code: {
        Args: { p_code: string }
        Returns: {
          code: string
          reward_cashback_cents: number
          reward_points: number
          status: string
        }[]
      }
      mark_opportunity_status: {
        Args: { _opportunity_id: string; _reason?: string; _status: string }
        Returns: boolean
      }
      mark_stale_opportunities: {
        Args: { expire_days?: number; stale_minutes?: number }
        Returns: {
          expired_count: number
          ignored_count: number
        }[]
      }
      my_professional_records: {
        Args: never
        Returns: {
          active: boolean
          id: string
          name: string
          shop_id: string
          specialty: string
        }[]
      }
      owns_professional_record: {
        Args: { _professional_id: string }
        Returns: boolean
      }
      politica_de_cancelamento_do_agendamento: {
        Args: { _appointment_id: string }
        Returns: {
          cobra: boolean
          horas_ate_o_horario: number
          janela_gratuita_horas: number
          percentual: number
          valor: number
        }[]
      }
      quest_clear_busy_intervals: {
        Args: { p_from: string; p_professional_id: string; p_to: string }
        Returns: number
      }
      quest_create_evolution_instance: {
        Args: { p_shop_id: string }
        Returns: {
          instance_id: string
          instance_name: string
        }[]
      }
      quest_disconnect_calendar: {
        Args: { p_professional_id: string; p_revoke?: boolean }
        Returns: boolean
      }
      quest_get_calendar_refresh_token: {
        Args: { p_professional_id: string }
        Returns: string
      }
      quest_get_tenant_credential: {
        Args: { p_key_name: string; p_provider: string; p_shop_id: string }
        Returns: string
      }
      quest_register_webhook_event: {
        Args: {
          p_external_event_id: string
          p_payload?: Json
          p_provider: string
          p_shop_id?: string
        }
        Returns: {
          event_id: string
          is_duplicate: boolean
        }[]
      }
      quest_set_tenant_credential_status: {
        Args: {
          p_error?: string
          p_key_name: string
          p_provider: string
          p_shop_id: string
          p_status: string
        }
        Returns: boolean
      }
      quest_store_calendar_connection: {
        Args: {
          p_calendar_id?: string
          p_email?: string
          p_professional_id: string
          p_refresh_token: string
          p_scope?: string
        }
        Returns: string
      }
      quest_store_tenant_credential: {
        Args: {
          p_key_name: string
          p_provider: string
          p_secret_value: string
          p_shop_id: string
        }
        Returns: string
      }
      quest_upsert_busy_intervals: {
        Args: { p_intervals: Json; p_professional_id: string }
        Returns: number
      }
      rate_limit_check: {
        Args: { _key: string; _limit: number; _window_seconds: number }
        Returns: {
          allowed: boolean
          current_count: number
          retry_after: number
        }[]
      }
      record_stock_movement: {
        Args: {
          _created_by?: string
          _idempotency_key?: string
          _kind: string
          _product_id: string
          _quantity: number
          _reason?: string
          _shop_id: string
        }
        Returns: {
          idempotent_hit: boolean
          movement_id: string
          new_balance: number
        }[]
      }
      redeem_reward_safe: {
        Args: {
          p_appointment_id?: string
          p_client_id: string
          p_created_by?: string
          p_notes?: string
          p_reward_id: string
          p_shop_id: string
        }
        Returns: {
          o_cost_cashback_cents: number
          o_cost_points: number
          o_discount_pct: number
          o_kind: string
          o_redemption_id: string
          o_service_id: string
        }[]
      }
      redeem_shop_claim_invite: {
        Args: { _token_hash: string; _user_id: string }
        Returns: {
          error: string
          ok: boolean
          shop_id: string
        }[]
      }
      release_conversation: {
        Args: { _conversation_id: string }
        Returns: undefined
      }
      release_hold: { Args: { _hold_id: string }; Returns: boolean }
      request_refund: {
        Args: {
          _amount_cents: number
          _appointment_id: string
          _provider?: string
          _reason: string
          _shop_id: string
        }
        Returns: string
      }
      reschedule_appointment: {
        Args: { _appointment_id: string; _ends_at: string; _starts_at: string }
        Returns: {
          error: string
          ok: boolean
        }[]
      }
      reschedule_appointment_safe: {
        Args: {
          _appointment_id: string
          _ends_at: string
          _professional_id: string
          _starts_at: string
        }
        Returns: {
          error: string
          ok: boolean
        }[]
      }
      saude_dos_hooks_de_cron: {
        Args: { _horas?: number }
        Returns: {
          com_status_http: number
          falhas_de_conexao: number
          janela_horas: number
          respostas: number
          saudavel: boolean
          taxa_de_falha: number
          ultimo_erro: string
        }[]
      }
      save_idempotency: {
        Args: {
          p_key: string
          p_operation: string
          p_request_hash: string
          p_response: Json
          p_status_code: number
          p_tenant_id: string
        }
        Returns: undefined
      }
      seed_default_business_hours: {
        Args: { _shop_id: string }
        Returns: undefined
      }
      shop_exists: { Args: { _shop_id: string }; Returns: boolean }
      shop_is_bookable: { Args: { _shop_id: string }; Returns: boolean }
      shop_is_not_canceled: { Args: { _shop_id: string }; Returns: boolean }
      shop_ready_for_bookings: {
        Args: { _shop_id: string }
        Returns: {
          missing: string[]
          ready: boolean
        }[]
      }
      sofia_log_action: {
        Args: { _kind: string; _payload?: Json; _shop_id: string }
        Returns: string
      }
      sofia_log_appointment_action: {
        Args: {
          _appointment_id?: string
          _customer_id?: string
          _input?: Json
          _kind: string
          _output?: Json
          _shop_id: string
          _status?: string
          _title: string
        }
        Returns: string
      }
      suggest_alternative_professionals: {
        Args: {
          _ends_at: string
          _exclude_professional?: string
          _shop_id: string
          _starts_at: string
        }
        Returns: {
          professional_id: string
          professional_name: string
        }[]
      }
      unaccent: { Args: { "": string }; Returns: string }
      upsert_public_booking_client: {
        Args: {
          _email?: string
          _name: string
          _phone: string
          _shop_id: string
        }
        Returns: string
      }
      user_belongs_to_shop: {
        Args: { _shop_id: string; _user_id: string }
        Returns: boolean
      }
    }
    Enums: {
      app_role:
        | "super_admin"
        | "owner"
        | "admin"
        | "manager"
        | "reception"
        | "customer"
        | "user"
      appointment_status:
        | "pending"
        | "confirmed"
        | "completed"
        | "canceled"
        | "no_show"
      domain_event_type:
        | "APPOINTMENT_CREATED"
        | "APPOINTMENT_UPDATED"
        | "APPOINTMENT_CANCELLED"
        | "APPOINTMENT_RESCHEDULED"
        | "APPOINTMENT_STATUS_CHANGED"
        | "PROFESSIONAL_BLOCK_CREATED"
        | "PROFESSIONAL_BLOCK_REMOVED"
        | "GOOGLE_BUSY_IMPORTED"
        | "GOOGLE_SYNC_REQUESTED"
        | "GOOGLE_SYNC_COMPLETED"
        | "WHATSAPP_BOOKING_REQUESTED"
        | "WHATSAPP_BOOKING_CREATED"
        | "WHATSAPP_REPLY_REQUESTED"
        | "CLIENT_UPSERTED"
        | "PAYMENT_CONFIRMED"
        | "PAYMENT_FAILED"
      member_role: "owner" | "admin" | "professional" | "manager" | "reception"
      outbox_status:
        | "PENDING"
        | "PROCESSING"
        | "DELIVERED"
        | "FAILED"
        | "DEAD_LETTER"
      sync_status_type: "idle" | "syncing" | "synced" | "error"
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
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
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      app_role: [
        "super_admin",
        "owner",
        "admin",
        "manager",
        "reception",
        "customer",
        "user",
      ],
      appointment_status: [
        "pending",
        "confirmed",
        "completed",
        "canceled",
        "no_show",
      ],
      domain_event_type: [
        "APPOINTMENT_CREATED",
        "APPOINTMENT_UPDATED",
        "APPOINTMENT_CANCELLED",
        "APPOINTMENT_RESCHEDULED",
        "APPOINTMENT_STATUS_CHANGED",
        "PROFESSIONAL_BLOCK_CREATED",
        "PROFESSIONAL_BLOCK_REMOVED",
        "GOOGLE_BUSY_IMPORTED",
        "GOOGLE_SYNC_REQUESTED",
        "GOOGLE_SYNC_COMPLETED",
        "WHATSAPP_BOOKING_REQUESTED",
        "WHATSAPP_BOOKING_CREATED",
        "WHATSAPP_REPLY_REQUESTED",
        "CLIENT_UPSERTED",
        "PAYMENT_CONFIRMED",
        "PAYMENT_FAILED",
      ],
      member_role: ["owner", "admin", "professional", "manager", "reception"],
      outbox_status: [
        "PENDING",
        "PROCESSING",
        "DELIVERED",
        "FAILED",
        "DEAD_LETTER",
      ],
      sync_status_type: ["idle", "syncing", "synced", "error"],
    },
  },
} as const
