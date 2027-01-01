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
      account_deletion_requests: {
        Row: {
          completed_at: string | null
          desistencia: string | null
          email: string | null
          id: string
          motivo: string | null
          requested_at: string
          status: string
          tipo: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          completed_at?: string | null
          desistencia?: string | null
          email?: string | null
          id?: string
          motivo?: string | null
          requested_at?: string
          status?: string
          tipo: string
          user_id: string
        }
        Update: {
          completed_at?: string | null
          desistencia?: string | null
          email?: string | null
          id?: string
          motivo?: string | null
          requested_at?: string
          status?: string
          tipo?: string
          user_id?: string
        }
        Relationships: []
      }
      activation_campaign_recipients: {
        Row: {
          campaign_id: string
          created_at: string
          delivered_at: string | null
          failure_code: string | null
          id: string
          opened_at: string | null
          pre_registration_id: string
          provider_message_id: string | null
          sent_at: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          campaign_id: string
          created_at?: string
          delivered_at?: string | null
          failure_code?: string | null
          id?: string
          opened_at?: string | null
          pre_registration_id: string
          provider_message_id?: string | null
          sent_at?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          campaign_id?: string
          created_at?: string
          delivered_at?: string | null
          failure_code?: string | null
          id?: string
          opened_at?: string | null
          pre_registration_id?: string
          provider_message_id?: string | null
          sent_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "activation_campaign_recipients_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "activation_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "activation_campaign_recipients_pre_registration_id_fkey"
            columns: ["pre_registration_id"]
            isOneToOne: false
            referencedRelation: "pre_registered_businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      activation_campaigns: {
        Row: {
          channel: string
          completed_at: string | null
          created_at: string
          created_by: string | null
          id: string
          name: string
          scheduled_at: string | null
          send_enabled: boolean
          started_at: string | null
          status: string
          updated_at: string
          vertical: string
        }
        ComputedFields: never
        Insert: {
          channel: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          name: string
          scheduled_at?: string | null
          send_enabled?: boolean
          started_at?: string | null
          status?: string
          updated_at?: string
          vertical: string
        }
        Update: {
          channel?: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          scheduled_at?: string | null
          send_enabled?: boolean
          started_at?: string | null
          status?: string
          updated_at?: string
          vertical?: string
        }
        Relationships: []
      }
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "actual_consumptions_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "actual_consumptions_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "v_low_stock"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "actual_consumptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "actual_consumptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "actual_consumptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "actual_consumptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "actual_consumptions_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "service_consumption_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      aesthetic_anamnesis: {
        Row: {
          answers: NonNullable<Json>
          client_id: string
          created_at: string
          id: string
          origem: string
          performed_at: string
          performed_by: string | null
          shop_id: string
          versao_formulario: number
        }
        ComputedFields: never
        Insert: {
          answers?: NonNullable<Json>
          client_id: string
          created_at?: string
          id?: string
          origem?: string
          performed_at?: string
          performed_by?: string | null
          shop_id: string
          versao_formulario?: number
        }
        Update: {
          answers?: NonNullable<Json>
          client_id?: string
          created_at?: string
          id?: string
          origem?: string
          performed_at?: string
          performed_by?: string | null
          shop_id?: string
          versao_formulario?: number
        }
        Relationships: [
          {
            foreignKeyName: "aesthetic_anamnesis_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "aesthetic_anamnesis_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_usage_logs: {
        Row: {
          audio_segundos: number | null
          cached_tokens: number | null
          caracteres: number | null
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
        ComputedFields: never
        Insert: {
          audio_segundos?: number | null
          cached_tokens?: number | null
          caracteres?: number | null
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
          audio_segundos?: number | null
          cached_tokens?: number | null
          caracteres?: number | null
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
      appointment_consumption_runs: {
        Row: {
          appointment_id: string
          completed_at: string
          consumptions_created: number
          id: string
          recorded_by: string | null
          service_id: string | null
          shop_id: string
          stock_movements_created: number
          template_snapshot: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          appointment_id: string
          completed_at?: string
          consumptions_created?: number
          id?: string
          recorded_by?: string | null
          service_id?: string | null
          shop_id: string
          stock_movements_created?: number
          template_snapshot?: NonNullable<Json>
        }
        Update: {
          appointment_id?: string
          completed_at?: string
          consumptions_created?: number
          id?: string
          recorded_by?: string | null
          service_id?: string | null
          shop_id?: string
          stock_movements_created?: number
          template_snapshot?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "appointment_consumption_runs_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: true
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_consumption_runs_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_consumption_runs_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_consumption_runs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_consumption_runs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_consumption_runs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_consumption_runs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointment_holds_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointment_holds_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointment_holds_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointment_holds_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_holds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_holds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_holds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_reminders_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointment_reminders_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointment_reminders_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      appointment_status_history: {
        Row: {
          appointment_id: string
          criado_em: string
          de: Database["public"]["Enums"]["appointment_status"] | null
          detalhes: Json | null
          evento: string
          feito_por: string | null
          id: string
          motivo: string | null
          origem: string
          para: Database["public"]["Enums"]["appointment_status"]
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          appointment_id: string
          criado_em?: string
          de?: Database["public"]["Enums"]["appointment_status"] | null
          detalhes?: Json | null
          evento: string
          feito_por?: string | null
          id?: string
          motivo?: string | null
          origem: string
          para: Database["public"]["Enums"]["appointment_status"]
          shop_id: string
        }
        Update: {
          appointment_id?: string
          criado_em?: string
          de?: Database["public"]["Enums"]["appointment_status"] | null
          detalhes?: Json | null
          evento?: string
          feito_por?: string | null
          id?: string
          motivo?: string | null
          origem?: string
          para?: Database["public"]["Enums"]["appointment_status"]
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "appointment_status_history_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
        ]
      }
      appointments: {
        Row: {
          agendado_por: string | null
          atendido_declaracao_em: string | null
          atendido_declaracao_versao: string | null
          atendido_id: string | null
          atendido_nome: string | null
          cancellation_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          check_in_token: string | null
          checked_in_at: string | null
          client_confirmed_at: string | null
          client_id: string | null
          confirmation_sent_at: string | null
          created_at: string
          desconto_cents: number
          ends_at: string
          google_event_id: string | null
          id: string
          last_synced_at: string | null
          notes: string | null
          payment_hold_until: string | null
          preco_a_confirmar: boolean
          preco_cheio_cents: number | null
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
          status_antes_da_falta:
            | Database["public"]["Enums"]["appointment_status"]
            | null
          survey_sent_at: string | null
          sync_status: Database["public"]["Enums"]["sync_status_type"] | null
          sync_version: number
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          agendado_por?: string | null
          atendido_declaracao_em?: string | null
          atendido_declaracao_versao?: string | null
          atendido_id?: string | null
          atendido_nome?: string | null
          cancellation_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          check_in_token?: string | null
          checked_in_at?: string | null
          client_confirmed_at?: string | null
          client_id?: string | null
          confirmation_sent_at?: string | null
          created_at?: string
          desconto_cents?: number
          ends_at: string
          google_event_id?: string | null
          id?: string
          last_synced_at?: string | null
          notes?: string | null
          payment_hold_until?: string | null
          preco_a_confirmar?: boolean
          preco_cheio_cents?: number | null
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
          status_antes_da_falta?:
            | Database["public"]["Enums"]["appointment_status"]
            | null
          survey_sent_at?: string | null
          sync_status?: Database["public"]["Enums"]["sync_status_type"] | null
          sync_version?: number
          updated_at?: string
          version?: number
        }
        Update: {
          agendado_por?: string | null
          atendido_declaracao_em?: string | null
          atendido_declaracao_versao?: string | null
          atendido_id?: string | null
          atendido_nome?: string | null
          cancellation_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          check_in_token?: string | null
          checked_in_at?: string | null
          client_confirmed_at?: string | null
          client_id?: string | null
          confirmation_sent_at?: string | null
          created_at?: string
          desconto_cents?: number
          ends_at?: string
          google_event_id?: string | null
          id?: string
          last_synced_at?: string | null
          notes?: string | null
          payment_hold_until?: string | null
          preco_a_confirmar?: boolean
          preco_cheio_cents?: number | null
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
          status_antes_da_falta?:
            | Database["public"]["Enums"]["appointment_status"]
            | null
          survey_sent_at?: string | null
          sync_status?: Database["public"]["Enums"]["sync_status_type"] | null
          sync_version?: number
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "appointments_atendido_id_fkey"
            columns: ["atendido_id"]
            isOneToOne: false
            referencedRelation: "atendidos_da_ficha"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointments_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointments_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointments_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "appointments_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_recurrence_parent_id_fkey"
            columns: ["recurrence_parent_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "appointments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      atendidos_da_ficha: {
        Row: {
          apelido: string
          archived_at: string | null
          client_id: string
          created_at: string
          id: string
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          apelido: string
          archived_at?: string | null
          client_id: string
          created_at?: string
          id?: string
          shop_id: string
        }
        Update: {
          apelido?: string
          archived_at?: string | null
          client_id?: string
          created_at?: string
          id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "atendidos_da_ficha_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "atendidos_da_ficha_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "atendidos_da_ficha_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "atendidos_da_ficha_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "atendidos_da_ficha_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "atendidos_da_ficha_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "atendidos_da_ficha_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "atendidos_da_ficha_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "atendidos_da_ficha_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          metadata: NonNullable<Json>
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type: string
          id?: string
          metadata?: NonNullable<Json>
          shop_id: string
        }
        Update: {
          action?: string
          actor_id?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          id?: string
          metadata?: NonNullable<Json>
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      automations: {
        Row: {
          active: boolean
          config: NonNullable<Json>
          created_at: string
          id: string
          kind: string
          last_run_at: string | null
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          config?: NonNullable<Json>
          created_at?: string
          id?: string
          kind: string
          last_run_at?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          config?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "automations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "automations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "automations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_cancellation_policies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_cancellation_policies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_cancellation_policies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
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
          desfeita_em: string | null
          desfeita_por: string | null
          dispute_status: string | null
          id: string
          motivo_desfeita: string | null
          notes: string | null
          professional_id: string | null
          reason: string | null
          refunded_amount_cents: number
          scheduled_at: string
          service_id: string | null
          service_value: number
          shop_id: string
          sinal_retido_cents: number
          stripe_error: string | null
          stripe_payment_intent_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          appointment_id: string
          charge_amount?: number
          charge_percent?: number
          charge_status?: string
          charged_at?: string | null
          client_id?: string | null
          created_at?: string
          desfeita_em?: string | null
          desfeita_por?: string | null
          dispute_status?: string | null
          id?: string
          motivo_desfeita?: string | null
          notes?: string | null
          professional_id?: string | null
          reason?: string | null
          refunded_amount_cents?: number
          scheduled_at: string
          service_id?: string | null
          service_value?: number
          shop_id: string
          sinal_retido_cents?: number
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
          desfeita_em?: string | null
          desfeita_por?: string | null
          dispute_status?: string | null
          id?: string
          motivo_desfeita?: string | null
          notes?: string | null
          professional_id?: string | null
          reason?: string | null
          refunded_amount_cents?: number
          scheduled_at?: string
          service_id?: string | null
          service_value?: number
          shop_id?: string
          sinal_retido_cents?: number
          stripe_error?: string | null
          stripe_payment_intent_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "barber_no_show_events_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_no_show_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_no_show_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          pelo_profissional: boolean
          professional_id: string | null
          reason: string | null
          serie_id: string | null
          shop_id: string
          starts_at: string
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          ends_at: string
          id?: string
          pelo_profissional?: boolean
          professional_id?: string | null
          reason?: string | null
          serie_id?: string | null
          shop_id: string
          starts_at: string
          title?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          ends_at?: string
          id?: string
          pelo_profissional?: boolean
          professional_id?: string | null
          reason?: string | null
          serie_id?: string | null
          shop_id?: string
          starts_at?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "barber_schedule_blocks_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_serie_id_fkey"
            columns: ["serie_id"]
            isOneToOne: false
            referencedRelation: "brizu_bloqueios_semanais"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_schedule_blocks_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          pedido_por: string | null
          professional_id: string | null
          service_id: string | null
          shop_id: string
          status: string
          updated_at: string
          window_end: string
          window_start: string
        }
        ComputedFields: never
        Insert: {
          client_id: string
          created_at?: string
          id?: string
          notes?: string | null
          offered_appointment_id?: string | null
          offered_at?: string | null
          pedido_por?: string | null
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
          pedido_por?: string | null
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_offered_appointment_id_fkey"
            columns: ["offered_appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      beauty_schedule_write_guard: {
        Row: {
          shop_id: string
          writer_xid: unknown
        }
        ComputedFields: never
        Insert: {
          shop_id: string
          writer_xid: unknown
        }
        Update: {
          shop_id?: string
          writer_xid?: unknown
        }
        Relationships: [
          {
            foreignKeyName: "beauty_schedule_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "beauty_schedule_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "beauty_schedule_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "beauty_schedule_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      beauty_services_write_guard: {
        Row: {
          shop_id: string
          writer_xid: unknown
        }
        ComputedFields: never
        Insert: {
          shop_id: string
          writer_xid: unknown
        }
        Update: {
          shop_id?: string
          writer_xid?: unknown
        }
        Relationships: [
          {
            foreignKeyName: "beauty_services_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "beauty_services_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "beauty_services_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "beauty_services_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      beauty_team_write_guard: {
        Row: {
          shop_id: string
          writer_xid: unknown
        }
        ComputedFields: never
        Insert: {
          shop_id: string
          writer_xid: unknown
        }
        Update: {
          shop_id?: string
          writer_xid?: unknown
        }
        Relationships: [
          {
            foreignKeyName: "beauty_team_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "beauty_team_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "beauty_team_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "beauty_team_write_guard_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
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
          metadata: NonNullable<Json>
          mime_type: string
          phase: string
          procedure_record_id: string | null
          shop_id: string
          size_bytes: number
          storage_path: string
          uploaded_by: string | null
        }
        ComputedFields: never
        Insert: {
          appointment_id?: string | null
          client_id: string
          created_at?: string
          id?: string
          metadata?: NonNullable<Json>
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
          metadata?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "before_after_photos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "before_after_photos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "before_after_photos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "before_after_photos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "before_after_photos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "before_after_photos_procedure_record_id_fkey"
            columns: ["procedure_record_id"]
            isOneToOne: false
            referencedRelation: "procedure_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "before_after_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "before_after_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "before_after_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "before_after_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
          metadata: NonNullable<Json>
          post_id: string | null
          started_at: string
          status: string
          trigger: string
          vertical: string
        }
        ComputedFields: never
        Insert: {
          brand: string
          error_message?: string | null
          finished_at?: string | null
          id?: string
          metadata?: NonNullable<Json>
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
          metadata?: NonNullable<Json>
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
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "blog_posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blog_post_tags_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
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
        ComputedFields: never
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
      brizu_ativacao_pix_trava: {
        Row: {
          ate: string
          dono: string
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          ate: string
          dono: string
          shop_id: string
        }
        Update: {
          ate?: string
          dono?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "brizu_ativacao_pix_trava_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_ativacao_pix_trava_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_ativacao_pix_trava_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_ativacao_pix_trava_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_bloqueios_semanais: {
        Row: {
          criada_em: string
          detalhe: string | null
          dia_da_semana: number
          encerrada_em: string | null
          fim: string | null
          id: string
          inicio: string | null
          materializado_ate: string | null
          professional_id: string | null
          shop_id: string
          titulo: string
          vale_ate: string | null
          vale_de: string
        }
        ComputedFields: never
        Insert: {
          criada_em?: string
          detalhe?: string | null
          dia_da_semana: number
          encerrada_em?: string | null
          fim?: string | null
          id?: string
          inicio?: string | null
          materializado_ate?: string | null
          professional_id?: string | null
          shop_id: string
          titulo: string
          vale_ate?: string | null
          vale_de: string
        }
        Update: {
          criada_em?: string
          detalhe?: string | null
          dia_da_semana?: number
          encerrada_em?: string | null
          fim?: string | null
          id?: string
          inicio?: string | null
          materializado_ate?: string | null
          professional_id?: string | null
          shop_id?: string
          titulo?: string
          vale_ate?: string | null
          vale_de?: string
        }
        Relationships: [
          {
            foreignKeyName: "brizu_bloqueios_semanais_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_bloqueios_semanais_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_bloqueios_semanais_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_bloqueios_semanais_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_bloqueios_semanais_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_bloqueios_semanais_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_checkout_intencoes: {
        Row: {
          ambiente: string
          atualizada_em: string
          caminho: string
          criada_em: string
          criando_ate: string | null
          criando_dono: string | null
          id: string
          price_id: string
          rodada: number
          session_id: string | null
          session_url: string | null
          shop_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          ambiente?: string
          atualizada_em?: string
          caminho: string
          criada_em?: string
          criando_ate?: string | null
          criando_dono?: string | null
          id?: string
          price_id: string
          rodada?: number
          session_id?: string | null
          session_url?: string | null
          shop_id: string
          user_id: string
        }
        Update: {
          ambiente?: string
          atualizada_em?: string
          caminho?: string
          criada_em?: string
          criando_ate?: string | null
          criando_dono?: string | null
          id?: string
          price_id?: string
          rodada?: number
          session_id?: string | null
          session_url?: string | null
          shop_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "brizu_checkout_intencoes_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_checkout_intencoes_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_checkout_intencoes_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_checkout_intencoes_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_checkout_meio: {
        Row: {
          ate: string
          atualizado_em: string
          dono: string
          gateway: string
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          ate: string
          atualizado_em?: string
          dono: string
          gateway: string
          shop_id: string
        }
        Update: {
          ate?: string
          atualizado_em?: string
          dono?: string
          gateway?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "brizu_checkout_meio_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_checkout_meio_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_checkout_meio_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_checkout_meio_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_devolucoes_do_plano: {
        Row: {
          ambiente: string
          assinatura: string
          aviso: string | null
          created_at: string
          erro: string | null
          escolha: string
          fatura: string
          id: string
          id_na_stripe: string | null
          meio: string | null
          motivo: string
          pagamento: string
          pedida_por: string | null
          periodo_fim: string
          periodo_inicio: string
          plano_em: string | null
          plano_erro: string | null
          shop_id: string | null
          situacao: string
          updated_at: string
          valor_cents: number
        }
        ComputedFields: never
        Insert: {
          ambiente: string
          assinatura: string
          aviso?: string | null
          created_at?: string
          erro?: string | null
          escolha: string
          fatura: string
          id: string
          id_na_stripe?: string | null
          meio?: string | null
          motivo: string
          pagamento: string
          pedida_por?: string | null
          periodo_fim: string
          periodo_inicio: string
          plano_em?: string | null
          plano_erro?: string | null
          shop_id?: string | null
          situacao?: string
          updated_at?: string
          valor_cents: number
        }
        Update: {
          ambiente?: string
          assinatura?: string
          aviso?: string | null
          created_at?: string
          erro?: string | null
          escolha?: string
          fatura?: string
          id?: string
          id_na_stripe?: string | null
          meio?: string | null
          motivo?: string
          pagamento?: string
          pedida_por?: string | null
          periodo_fim?: string
          periodo_inicio?: string
          plano_em?: string | null
          plano_erro?: string | null
          shop_id?: string | null
          situacao?: string
          updated_at?: string
          valor_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "brizu_devolucoes_do_plano_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_devolucoes_do_plano_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_devolucoes_do_plano_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_devolucoes_do_plano_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_dominios: {
        Row: {
          codigo: string
          codigo_expira_em: string
          conferido_em: string | null
          criado_em: string
          dominio: string
          falhas: number
          id: string
          shop_id: string
          tentado_em: string | null
          verificado_em: string | null
        }
        ComputedFields: never
        Insert: {
          codigo?: string
          codigo_expira_em?: string
          conferido_em?: string | null
          criado_em?: string
          dominio: string
          falhas?: number
          id?: string
          shop_id: string
          tentado_em?: string | null
          verificado_em?: string | null
        }
        Update: {
          codigo?: string
          codigo_expira_em?: string
          conferido_em?: string | null
          criado_em?: string
          dominio?: string
          falhas?: number
          id?: string
          shop_id?: string
          tentado_em?: string | null
          verificado_em?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "brizu_dominios_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_dominios_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_dominios_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_dominios_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_feriados_regionais: {
        Row: {
          ano: number
          codigo_ibge: number | null
          data: string
          id: number
          nome: string
          tipo: string
          uf: string
        }
        ComputedFields: never
        Insert: {
          ano: number
          codigo_ibge?: number | null
          data: string
          id?: never
          nome: string
          tipo: string
          uf: string
        }
        Update: {
          ano?: number
          codigo_ibge?: number | null
          data?: string
          id?: never
          nome?: string
          tipo?: string
          uf?: string
        }
        Relationships: [
          {
            foreignKeyName: "brizu_feriados_regionais_codigo_ibge_fkey"
            columns: ["codigo_ibge"]
            isOneToOne: false
            referencedRelation: "brizu_municipios"
            referencedColumns: ["codigo_ibge"]
          },
        ]
      }
      brizu_feriados_regionais_cargas: {
        Row: {
          ano: number
          carregado_em: string
          descartados: NonNullable<Json>
          estaduais: number
          fonte: string
          municipais: number
          versao: string
        }
        ComputedFields: never
        Insert: {
          ano: number
          carregado_em?: string
          descartados: NonNullable<Json>
          estaduais: number
          fonte: string
          municipais: number
          versao: string
        }
        Update: {
          ano?: number
          carregado_em?: string
          descartados?: NonNullable<Json>
          estaduais?: number
          fonte?: string
          municipais?: number
          versao?: string
        }
        Relationships: []
      }
      brizu_historico_do_livro: {
        Row: {
          appointment_id: string | null
          categoria_antes_id: string | null
          categoria_depois_id: string | null
          comanda_id: string | null
          cupom: string | null
          desconto_cents: number
          descricao_antes: string | null
          descricao_depois: string | null
          dia_antes: string
          dia_depois: string | null
          explicacao: string | null
          feito_em: string
          feito_por: string | null
          forma_antes: string | null
          forma_depois: string | null
          id: string
          lancamento_id: string
          motivo: string
          sessao_antes_id: string | null
          shop_id: string
          tipo: string | null
          valor_antes_cents: number
          valor_depois_cents: number
        }
        ComputedFields: never
        Insert: {
          appointment_id?: string | null
          categoria_antes_id?: string | null
          categoria_depois_id?: string | null
          comanda_id?: string | null
          cupom?: string | null
          desconto_cents?: number
          descricao_antes?: string | null
          descricao_depois?: string | null
          dia_antes: string
          dia_depois?: string | null
          explicacao?: string | null
          feito_em?: string
          feito_por?: string | null
          forma_antes?: string | null
          forma_depois?: string | null
          id?: string
          lancamento_id: string
          motivo: string
          sessao_antes_id?: string | null
          shop_id: string
          tipo?: string | null
          valor_antes_cents: number
          valor_depois_cents: number
        }
        Update: {
          appointment_id?: string | null
          categoria_antes_id?: string | null
          categoria_depois_id?: string | null
          comanda_id?: string | null
          cupom?: string | null
          desconto_cents?: number
          descricao_antes?: string | null
          descricao_depois?: string | null
          dia_antes?: string
          dia_depois?: string | null
          explicacao?: string | null
          feito_em?: string
          feito_por?: string | null
          forma_antes?: string | null
          forma_depois?: string | null
          id?: string
          lancamento_id?: string
          motivo?: string
          sessao_antes_id?: string | null
          shop_id?: string
          tipo?: string | null
          valor_antes_cents?: number
          valor_depois_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "brizu_historico_do_livro_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_historico_do_livro_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_historico_do_livro_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_historico_do_livro_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_horarios_especiais: {
        Row: {
          abre: string
          dia: string
          fecha: string
          motivo: string | null
          pausa_fim: string | null
          pausa_inicio: string | null
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          abre: string
          dia: string
          fecha: string
          motivo?: string | null
          pausa_fim?: string | null
          pausa_inicio?: string | null
          shop_id: string
        }
        Update: {
          abre?: string
          dia?: string
          fecha?: string
          motivo?: string | null
          pausa_fim?: string | null
          pausa_inicio?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "brizu_horarios_especiais_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_horarios_especiais_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_horarios_especiais_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_horarios_especiais_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_lembretes_cobranca: {
        Row: {
          canais: string[]
          entregue: boolean
          entregue_em: string | null
          reservado_em: string
          shop_id: string
          tipo: string
          vencimento: string
        }
        ComputedFields: never
        Insert: {
          canais?: string[]
          entregue?: boolean
          entregue_em?: string | null
          reservado_em?: string
          shop_id: string
          tipo: string
          vencimento: string
        }
        Update: {
          canais?: string[]
          entregue?: boolean
          entregue_em?: string | null
          reservado_em?: string
          shop_id?: string
          tipo?: string
          vencimento?: string
        }
        Relationships: [
          {
            foreignKeyName: "brizu_lembretes_cobranca_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_lembretes_cobranca_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_lembretes_cobranca_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_lembretes_cobranca_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_marcos: {
        Row: {
          em: string
          nome: string
        }
        ComputedFields: never
        Insert: {
          em?: string
          nome: string
        }
        Update: {
          em?: string
          nome?: string
        }
        Relationships: []
      }
      brizu_municipios: {
        Row: {
          codigo_ibge: number
          fuso: string
          nome: string
          nome_normalizado: string | null
          uf: string
        }
        ComputedFields: never
        Insert: {
          codigo_ibge: number
          fuso: string
          nome: string
          nome_normalizado?: never
          uf: string
        }
        Update: {
          codigo_ibge?: number
          fuso?: string
          nome?: string
          nome_normalizado?: never
          uf?: string
        }
        Relationships: []
      }
      brizu_observacoes_da_ficha: {
        Row: {
          atualizada_em: string
          client_id: string
          shop_id: string
          texto: string
        }
        ComputedFields: never
        Insert: {
          atualizada_em?: string
          client_id: string
          shop_id: string
          texto: string
        }
        Update: {
          atualizada_em?: string
          client_id?: string
          shop_id?: string
          texto?: string
        }
        Relationships: [
          {
            foreignKeyName: "brizu_observacoes_da_ficha_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brizu_observacoes_da_ficha_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brizu_observacoes_da_ficha_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_observacoes_da_ficha_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brizu_observacoes_da_ficha_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brizu_observacoes_da_ficha_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_observacoes_da_ficha_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_observacoes_da_ficha_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_observacoes_da_ficha_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_observacoes_do_cliente: {
        Row: {
          appointment_id: string
          criada_em: string
          shop_id: string
          texto: string
        }
        ComputedFields: never
        Insert: {
          appointment_id: string
          criada_em?: string
          shop_id: string
          texto: string
        }
        Update: {
          appointment_id?: string
          criada_em?: string
          shop_id?: string
          texto?: string
        }
        Relationships: [
          {
            foreignKeyName: "brizu_observacoes_do_cliente_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: true
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_observacoes_do_cliente_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_observacoes_do_cliente_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brizu_observacoes_do_cliente_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brizu_observacoes_do_cliente_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_rotina_trava: {
        Row: {
          ate: string
          dono: string
          nome: string
        }
        ComputedFields: never
        Insert: {
          ate: string
          dono: string
          nome: string
        }
        Update: {
          ate?: string
          dono?: string
          nome?: string
        }
        Relationships: []
      }
      brizu_tentativas_cobranca_falta: {
        Row: {
          chave: string
          created_at: string
          customer_id: string
          event_id: string
          id: string
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          chave: string
          created_at?: string
          customer_id: string
          event_id: string
          id?: string
          shop_id: string
        }
        Update: {
          chave?: string
          created_at?: string
          customer_id?: string
          event_id?: string
          id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "brizu_tentativas_cobranca_falta_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "barber_no_show_events"
            referencedColumns: ["id"]
          },
        ]
      }
      brizu_termos_versoes: {
        Row: {
          clausula_contestacao: boolean
          exige_novo_aceite: boolean
          numero: number
          publicada_em: string
          resumo: string
          texto: string
          vale_desde: string
        }
        ComputedFields: never
        Insert: {
          clausula_contestacao?: boolean
          exige_novo_aceite: boolean
          numero: number
          publicada_em?: string
          resumo: string
          texto: string
          vale_desde: string
        }
        Update: {
          clausula_contestacao?: boolean
          exige_novo_aceite?: boolean
          numero?: number
          publicada_em?: string
          resumo?: string
          texto?: string
          vale_desde?: string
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
          mapping: NonNullable<Json>
          shop_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          client_id: string
          cloned_from?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          mapping?: NonNullable<Json>
          shop_id: string
          version?: number
        }
        Update: {
          client_id?: string
          cloned_from?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          mapping?: NonNullable<Json>
          shop_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "brow_mappings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_mappings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_mappings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_mappings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_mappings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_mappings_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_mappings_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_mappings_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_mappings_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      brow_profiles: {
        Row: {
          allergies: NonNullable<Json>
          brow_condition: string | null
          client_id: string
          created_at: string
          created_by: string | null
          id: string
          notes: string | null
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          allergies?: NonNullable<Json>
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
          allergies?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          metadata: NonNullable<Json>
          notes: string | null
          recorded_by: string | null
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          appointment_id?: string | null
          brow_mapping_id?: string | null
          client_id: string
          created_at?: string
          id?: string
          metadata?: NonNullable<Json>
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
          metadata?: NonNullable<Json>
          notes?: string | null
          recorded_by?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "brow_service_records_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_service_records_brow_mapping_id_fkey"
            columns: ["brow_mapping_id"]
            isOneToOne: false
            referencedRelation: "brow_mappings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "brow_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "brow_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "brow_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "business_hours_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "business_hours_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "business_hours_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "calendar_busy_blocks_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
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
          segment: NonNullable<Json>
          sent_count: number
          shop_id: string
          status: string
          type: string
          updated_at: string
        }
        ComputedFields: never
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
          segment?: NonNullable<Json>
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
          segment?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "campaigns_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaigns_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "campaigns_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_movements: {
        Row: {
          amount_cents: number
          chave: string | null
          created_at: string
          created_by: string | null
          id: string
          kind: string
          lancamento_id: string | null
          reason: string | null
          session_id: string
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          chave?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          kind: string
          lancamento_id?: string | null
          reason?: string | null
          session_id: string
          shop_id: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          chave?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          kind?: string
          lancamento_id?: string | null
          reason?: string | null
          session_id?: string
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_movements_lancamento_id_fkey"
            columns: ["lancamento_id"]
            isOneToOne: false
            referencedRelation: "finance_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_movements_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "cash_register_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_register_sessions: {
        Row: {
          aguarda_conferencia: boolean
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
          sessao_anterior: string | null
          shop_id: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          aguarda_conferencia?: boolean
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
          sessao_anterior?: string | null
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          aguarda_conferencia?: boolean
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
          sessao_anterior?: string | null
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_register_sessions_sessao_anterior_fkey"
            columns: ["sessao_anterior"]
            isOneToOne: false
            referencedRelation: "cash_register_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_register_sessions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_register_sessions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_register_sessions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_register_sessions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      catalog_removal_requests: {
        Row: {
          cidade: string | null
          contato: string | null
          contato_consentido_em: string | null
          created_at: string
          id: string
          motivo: string | null
          pre_registration_id: string | null
          resolucao_motivo: string | null
          resolvido_em: string | null
          resolvido_por: string | null
          slug: string
          status: string
          uf: string | null
        }
        ComputedFields: never
        Insert: {
          cidade?: string | null
          contato?: string | null
          contato_consentido_em?: string | null
          created_at?: string
          id?: string
          motivo?: string | null
          pre_registration_id?: string | null
          resolucao_motivo?: string | null
          resolvido_em?: string | null
          resolvido_por?: string | null
          slug: string
          status?: string
          uf?: string | null
        }
        Update: {
          cidade?: string | null
          contato?: string | null
          contato_consentido_em?: string | null
          created_at?: string
          id?: string
          motivo?: string | null
          pre_registration_id?: string | null
          resolucao_motivo?: string | null
          resolvido_em?: string | null
          resolvido_por?: string | null
          slug?: string
          status?: string
          uf?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "catalog_removal_requests_pre_registration_id_fkey"
            columns: ["pre_registration_id"]
            isOneToOne: false
            referencedRelation: "pre_registered_businesses"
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "chemical_history_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "chemical_history_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chemical_history_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "chemical_history_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "chemical_history_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "chemical_history_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chemical_history_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "chemical_history_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          origem: string | null
          revoked_at: string | null
          shop_id: string
          status: string
          supersedes_id: string | null
          texto_apresentado: string | null
        }
        ComputedFields: never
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
          origem?: string | null
          revoked_at?: string | null
          shop_id: string
          status: string
          supersedes_id?: string | null
          texto_apresentado?: string | null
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
          origem?: string | null
          revoked_at?: string | null
          shop_id?: string
          status?: string
          supersedes_id?: string | null
          texto_apresentado?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_consents_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_consents_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_consents_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_consents_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_consents_supersedes_id_fkey"
            columns: ["supersedes_id"]
            isOneToOne: false
            referencedRelation: "client_consents"
            referencedColumns: ["id"]
          },
        ]
      }
      client_google_contacts: {
        Row: {
          client_id: string
          conta_google: string
          etag: string | null
          professional_id: string
          reserva: string
          reservado_em: string
          resource_name: string | null
          shop_id: string
          synced_at: string | null
        }
        ComputedFields: never
        Insert: {
          client_id: string
          conta_google?: string
          etag?: string | null
          professional_id: string
          reserva?: string
          reservado_em?: string
          resource_name?: string | null
          shop_id: string
          synced_at?: string | null
        }
        Update: {
          client_id?: string
          conta_google?: string
          etag?: string | null
          professional_id?: string
          reserva?: string
          reservado_em?: string
          resource_name?: string | null
          shop_id?: string
          synced_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "client_google_contacts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_google_contacts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_google_contacts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_google_contacts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_google_contacts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_google_contacts_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_google_contacts_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_google_contacts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_google_contacts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_google_contacts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_google_contacts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_group_members_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_group_members_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_group_members_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_group_members_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_group_members_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "client_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_group_members_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_group_members_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_group_members_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_group_members_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_groups_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_groups_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_groups_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          pedido_id: string | null
          price_paid_cents: number
          purchased_at: string
          sessions_used: number
          shop_id: string
          status: string
          total_sessions: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          client_id: string
          created_at?: string
          expires_at?: string | null
          id?: string
          package_id: string
          pedido_id?: string | null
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
          pedido_id?: string | null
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_packages_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_packages_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_packages_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_packages_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_packages_package_id_fkey"
            columns: ["package_id"]
            isOneToOne: false
            referencedRelation: "service_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_packages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_packages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_packages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_packages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_photos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_photos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_photos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_photos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_photos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "client_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "client_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      clientes_telefone_conciliacao: {
        Row: {
          client_ids: string[]
          criado_em: string
          id: string
          motivo: string
          resolvido_em: string | null
          resolvido_por: string | null
          shop_id: string
          titular_id: string | null
        }
        ComputedFields: never
        Insert: {
          client_ids: string[]
          criado_em?: string
          id?: string
          motivo: string
          resolvido_em?: string | null
          resolvido_por?: string | null
          shop_id: string
          titular_id?: string | null
        }
        Update: {
          client_ids?: string[]
          criado_em?: string
          id?: string
          motivo?: string
          resolvido_em?: string | null
          resolvido_por?: string | null
          shop_id?: string
          titular_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "clientes_telefone_conciliacao_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clientes_telefone_conciliacao_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clientes_telefone_conciliacao_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clientes_telefone_conciliacao_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clientes_telefone_conciliacao_titular_id_fkey"
            columns: ["titular_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "clientes_telefone_conciliacao_titular_id_fkey"
            columns: ["titular_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "clientes_telefone_conciliacao_titular_id_fkey"
            columns: ["titular_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clientes_telefone_conciliacao_titular_id_fkey"
            columns: ["titular_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "clientes_telefone_conciliacao_titular_id_fkey"
            columns: ["titular_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
        ]
      }
      clients: {
        Row: {
          anonimizada_em: string | null
          archived_at: string | null
          archived_by: string | null
          auth_user_id: string | null
          birthday: string | null
          cashback_balance: number
          created_at: string
          default_payment_method_id: string | null
          email: string | null
          email_informado_pelo_cliente: boolean
          id: string
          loyalty_points: number
          name: string
          notes: string | null
          phone: string
          preferred_professional_id: string | null
          reliability_score: number
          shop_id: string
          stripe_customer_id: string | null
          telefone_em_conciliacao: boolean
          total_canceled: number
          total_completed: number
          total_no_shows: number
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          anonimizada_em?: string | null
          archived_at?: string | null
          archived_by?: string | null
          auth_user_id?: string | null
          birthday?: string | null
          cashback_balance?: number
          created_at?: string
          default_payment_method_id?: string | null
          email?: string | null
          email_informado_pelo_cliente?: boolean
          id?: string
          loyalty_points?: number
          name: string
          notes?: string | null
          phone: string
          preferred_professional_id?: string | null
          reliability_score?: number
          shop_id: string
          stripe_customer_id?: string | null
          telefone_em_conciliacao?: boolean
          total_canceled?: number
          total_completed?: number
          total_no_shows?: number
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          anonimizada_em?: string | null
          archived_at?: string | null
          archived_by?: string | null
          auth_user_id?: string | null
          birthday?: string | null
          cashback_balance?: number
          created_at?: string
          default_payment_method_id?: string | null
          email?: string | null
          email_informado_pelo_cliente?: boolean
          id?: string
          loyalty_points?: number
          name?: string
          notes?: string | null
          phone?: string
          preferred_professional_id?: string | null
          reliability_score?: number
          shop_id?: string
          stripe_customer_id?: string | null
          telefone_em_conciliacao?: boolean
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
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_preferred_professional_id_fkey"
            columns: ["preferred_professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      color_formulas: {
        Row: {
          client_id: string
          cloned_from: string | null
          components: NonNullable<Json>
          created_at: string
          created_by: string | null
          id: string
          name: string
          notes: string | null
          shop_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          client_id: string
          cloned_from?: string | null
          components?: NonNullable<Json>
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
          components?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "color_formulas_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "color_formulas_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "color_formulas_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "color_formulas_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "color_formulas_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "color_formulas_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "color_formulas_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "color_formulas_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          incluido_por: string | null
          kind: string
          name: string
          preco_cadastro_cents: number | null
          product_id: string | null
          professional_id: string | null
          quantity: number
          service_id: string | null
          shop_id: string
          total_cents: number
          unit_price_cents: number
        }
        ComputedFields: never
        Insert: {
          comanda_id: string
          created_at?: string
          id?: string
          incluido_por?: string | null
          kind: string
          name: string
          preco_cadastro_cents?: number | null
          product_id?: string | null
          professional_id?: string | null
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
          incluido_por?: string | null
          kind?: string
          name?: string
          preco_cadastro_cents?: number | null
          product_id?: string | null
          professional_id?: string | null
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
            isOneToOne: false
            referencedRelation: "comandas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "v_low_stock"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comanda_items_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comanda_items_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comanda_items_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          pago_online_cents: number
          payment_method: string | null
          professional_id: string | null
          shop_id: string
          status: string
          total_cents: number
          updated_at: string
        }
        ComputedFields: never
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
          pago_online_cents?: number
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
          pago_online_cents?: number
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "comandas_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "comandas_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "comandas_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "comandas_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comandas_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "comandas_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "comandas_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      commissions: {
        Row: {
          amount: number
          appointment_id: string | null
          base_centavos: number | null
          client_package_id: string | null
          comanda_item_id: string | null
          created_at: string
          desfeita_em: string | null
          diferenca_de: string | null
          id: string
          motivo_do_cancelamento: string | null
          paid_at: string | null
          percentual: number | null
          professional_id: string
          sessao_do_pacote: number | null
          shop_id: string
          status: string
          subscription_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount?: number
          appointment_id?: string | null
          base_centavos?: number | null
          client_package_id?: string | null
          comanda_item_id?: string | null
          created_at?: string
          desfeita_em?: string | null
          diferenca_de?: string | null
          id?: string
          motivo_do_cancelamento?: string | null
          paid_at?: string | null
          percentual?: number | null
          professional_id: string
          sessao_do_pacote?: number | null
          shop_id: string
          status?: string
          subscription_id?: string | null
          updated_at?: string
        }
        Update: {
          amount?: number
          appointment_id?: string | null
          base_centavos?: number | null
          client_package_id?: string | null
          comanda_item_id?: string | null
          created_at?: string
          desfeita_em?: string | null
          diferenca_de?: string | null
          id?: string
          motivo_do_cancelamento?: string | null
          paid_at?: string | null
          percentual?: number | null
          professional_id?: string
          sessao_do_pacote?: number | null
          shop_id?: string
          status?: string
          subscription_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "commissions_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_client_package_id_fkey"
            columns: ["client_package_id"]
            isOneToOne: false
            referencedRelation: "client_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_comanda_item_id_fkey"
            columns: ["comanda_item_id"]
            isOneToOne: false
            referencedRelation: "comanda_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_diferenca_de_fkey"
            columns: ["diferenca_de"]
            isOneToOne: false
            referencedRelation: "commissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "commissions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "commissions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commissions_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "subscriptions"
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "conversation_tags_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversation_tags_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "conversation_tags_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      convites_de_equipe: {
        Row: {
          criado_em: string
          criado_por: string
          email: string
          enviado_em: string | null
          expira_em: string
          id: string
          papel: Database["public"]["Enums"]["member_role"]
          professional_id: string | null
          shop_id: string
          token_hash: string
        }
        ComputedFields: never
        Insert: {
          criado_em?: string
          criado_por: string
          email: string
          enviado_em?: string | null
          expira_em: string
          id?: string
          papel: Database["public"]["Enums"]["member_role"]
          professional_id?: string | null
          shop_id: string
          token_hash: string
        }
        Update: {
          criado_em?: string
          criado_por?: string
          email?: string
          enviado_em?: string | null
          expira_em?: string
          id?: string
          papel?: Database["public"]["Enums"]["member_role"]
          professional_id?: string | null
          shop_id?: string
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "convites_de_equipe_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "convites_de_equipe_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "convites_de_equipe_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "convites_de_equipe_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "convites_de_equipe_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "convites_de_equipe_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      coupon_redemptions: {
        Row: {
          appointment_id: string | null
          client_id: string | null
          comanda_id: string | null
          coupon_id: string
          discount_cents: number
          id: string
          redeemed_at: string
          redeemed_by: string | null
          shop_id: string
          subtotal_cents: number
        }
        ComputedFields: never
        Insert: {
          appointment_id?: string | null
          client_id?: string | null
          comanda_id?: string | null
          coupon_id: string
          discount_cents: number
          id?: string
          redeemed_at?: string
          redeemed_by?: string | null
          shop_id: string
          subtotal_cents: number
        }
        Update: {
          appointment_id?: string | null
          client_id?: string | null
          comanda_id?: string | null
          coupon_id?: string
          discount_cents?: number
          id?: string
          redeemed_at?: string
          redeemed_by?: string | null
          shop_id?: string
          subtotal_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "coupon_redemptions_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_redemptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "coupon_redemptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "coupon_redemptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_redemptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "coupon_redemptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "coupon_redemptions_comanda_id_fkey"
            columns: ["comanda_id"]
            isOneToOne: false
            referencedRelation: "comandas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_redemptions_coupon_id_fkey"
            columns: ["coupon_id"]
            isOneToOne: false
            referencedRelation: "coupons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "coupon_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupon_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "coupon_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "coupons_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coupons_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "coupons_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_payment_disputes: {
        Row: {
          aberta_em: string
          amount_cents: number
          conferir_em: string
          created_at: string
          encerrada_em: string | null
          id: string
          lida_em: string
          payment_id: string
          prazo: string | null
          provas_enviadas_em: string | null
          sem_ficha_em: string | null
          shop_id: string
          situacao: string
          stripe_dispute_id: string
          stripe_status: string
          tarifa_cents: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          aberta_em: string
          amount_cents: number
          conferir_em: string
          created_at?: string
          encerrada_em?: string | null
          id?: string
          lida_em: string
          payment_id: string
          prazo?: string | null
          provas_enviadas_em?: string | null
          sem_ficha_em?: string | null
          shop_id: string
          situacao: string
          stripe_dispute_id: string
          stripe_status: string
          tarifa_cents?: number | null
          updated_at?: string
        }
        Update: {
          aberta_em?: string
          amount_cents?: number
          conferir_em?: string
          created_at?: string
          encerrada_em?: string | null
          id?: string
          lida_em?: string
          payment_id?: string
          prazo?: string | null
          provas_enviadas_em?: string | null
          sem_ficha_em?: string | null
          shop_id?: string
          situacao?: string
          stripe_dispute_id?: string
          stripe_status?: string
          tarifa_cents?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_payment_disputes_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "customer_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_payment_disputes_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payment_disputes_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_payment_disputes_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payment_disputes_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_payment_refund_attempts: {
        Row: {
          amount_cents: number
          confirmed_at: string | null
          created_at: string
          expected_refunded_cents: number
          id: string
          payment_id: string
          provider: string
          provider_error: string | null
          provider_refund_correlation_id: string
          provider_refund_end_to_end_id: string | null
          shop_id: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          confirmed_at?: string | null
          created_at?: string
          expected_refunded_cents: number
          id?: string
          payment_id: string
          provider: string
          provider_error?: string | null
          provider_refund_correlation_id: string
          provider_refund_end_to_end_id?: string | null
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          confirmed_at?: string | null
          created_at?: string
          expected_refunded_cents?: number
          id?: string
          payment_id?: string
          provider?: string
          provider_error?: string | null
          provider_refund_correlation_id?: string
          provider_refund_end_to_end_id?: string | null
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_payment_refund_attempts_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "customer_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_payment_refund_attempts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payment_refund_attempts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_payment_refund_attempts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payment_refund_attempts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_payment_refunds: {
        Row: {
          amount_cents: number
          conferida_em: string | null
          conferida_por: string | null
          created_at: string
          failure_reason: string | null
          id: string
          idempotency_key: string
          origem: string
          payment_id: string
          refund_application_fee: boolean
          repasse_cents: number | null
          repasse_refeito_em: string | null
          requested_by: string | null
          shop_id: string
          status: string
          stripe_refund_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          conferida_em?: string | null
          conferida_por?: string | null
          created_at?: string
          failure_reason?: string | null
          id?: string
          idempotency_key: string
          origem?: string
          payment_id: string
          refund_application_fee?: boolean
          repasse_cents?: number | null
          repasse_refeito_em?: string | null
          requested_by?: string | null
          shop_id: string
          status?: string
          stripe_refund_id?: string | null
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          conferida_em?: string | null
          conferida_por?: string | null
          created_at?: string
          failure_reason?: string | null
          id?: string
          idempotency_key?: string
          origem?: string
          payment_id?: string
          refund_application_fee?: boolean
          repasse_cents?: number | null
          repasse_refeito_em?: string | null
          requested_by?: string | null
          shop_id?: string
          status?: string
          stripe_refund_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_payment_refunds_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "customer_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          failure_reason: string | null
          id: string
          idempotency_key: string | null
          method: string
          paid_at: string | null
          platform_fee_cents: number
          provider: string
          provider_br_code: string | null
          provider_charge_id: string | null
          provider_checkout_session_id: string | null
          provider_checkout_url: string | null
          provider_payment_id: string | null
          refunded_cents: number
          service_name: string
          shop_id: string
          status: string
          stripe_checkout_params: Json | null
          stripe_destination_account: string | null
          termos_versao: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          appointment_id?: string | null
          client_id?: string | null
          created_at?: string
          currency?: string
          customer_name?: string
          deposit_amount_cents?: number | null
          failure_reason?: string | null
          id?: string
          idempotency_key?: string | null
          method: string
          paid_at?: string | null
          platform_fee_cents?: number
          provider: string
          provider_br_code?: string | null
          provider_charge_id?: string | null
          provider_checkout_session_id?: string | null
          provider_checkout_url?: string | null
          provider_payment_id?: string | null
          refunded_cents?: number
          service_name?: string
          shop_id: string
          status?: string
          stripe_checkout_params?: Json | null
          stripe_destination_account?: string | null
          termos_versao?: number | null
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
          failure_reason?: string | null
          id?: string
          idempotency_key?: string | null
          method?: string
          paid_at?: string | null
          platform_fee_cents?: number
          provider?: string
          provider_br_code?: string | null
          provider_charge_id?: string | null
          provider_checkout_session_id?: string | null
          provider_checkout_url?: string | null
          provider_payment_id?: string | null
          refunded_cents?: number
          service_name?: string
          shop_id?: string
          status?: string
          stripe_checkout_params?: Json | null
          stripe_destination_account?: string | null
          termos_versao?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_payments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_payments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customer_payments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          payload: NonNullable<Json>
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          attempt_count: number
          created_at?: string
          error?: string | null
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          outbox_event_id: string
          payload?: NonNullable<Json>
          tenant_id: string
        }
        Update: {
          attempt_count?: number
          created_at?: string
          error?: string | null
          event_type?: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          outbox_event_id?: string
          payload?: NonNullable<Json>
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "dead_letter_events_outbox_event_id_fkey"
            columns: ["outbox_event_id"]
            isOneToOne: false
            referencedRelation: "outbox_events"
            referencedColumns: ["id"]
          },
        ]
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
        ComputedFields: never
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
        Relationships: [
          {
            foreignKeyName: "device_tokens_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "device_tokens_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "device_tokens_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "device_tokens_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      domain_events: {
        Row: {
          aggregate_id: string
          aggregate_type: string
          attempt_count: number
          autor: string | null
          correlation_id: string | null
          created_at: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id: string
          idempotency_key: string | null
          last_error: string | null
          payload: NonNullable<Json>
          published_at: string | null
          request_id: string | null
          source: string
          tenant_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          aggregate_id: string
          aggregate_type: string
          attempt_count?: number
          autor?: string | null
          correlation_id?: string | null
          created_at?: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          idempotency_key?: string | null
          last_error?: string | null
          payload?: NonNullable<Json>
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
          autor?: string | null
          correlation_id?: string | null
          created_at?: string
          event_type?: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          idempotency_key?: string | null
          last_error?: string | null
          payload?: NonNullable<Json>
          published_at?: string | null
          request_id?: string | null
          source?: string
          tenant_id?: string
          version?: number
        }
        Relationships: []
      }
      domain_events_arquivo_b9: {
        Row: {
          aggregate_id: string
          aggregate_type: string
          arquivado_em: string
          attempt_count: number
          correlation_id: string | null
          created_at: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id: string
          idempotency_key: string | null
          last_error: string | null
          payload: NonNullable<Json>
          published_at: string | null
          request_id: string | null
          source: string
          tenant_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          aggregate_id: string
          aggregate_type: string
          arquivado_em?: string
          attempt_count?: number
          correlation_id?: string | null
          created_at?: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          idempotency_key?: string | null
          last_error?: string | null
          payload?: NonNullable<Json>
          published_at?: string | null
          request_id?: string | null
          source?: string
          tenant_id: string
          version?: number
        }
        Update: {
          aggregate_id?: string
          aggregate_type?: string
          arquivado_em?: string
          attempt_count?: number
          correlation_id?: string | null
          created_at?: string
          event_type?: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          idempotency_key?: string | null
          last_error?: string | null
          payload?: NonNullable<Json>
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "equipment_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "equipment_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "equipment_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
      evolution_instance_operation_leases: {
        Row: {
          desired_state: string
          generation: number
          instance_name: string | null
          lease_expires_at: string | null
          lease_token: string | null
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          desired_state?: string
          generation?: number
          instance_name?: string | null
          lease_expires_at?: string | null
          lease_token?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          desired_state?: string
          generation?: number
          instance_name?: string | null
          lease_expires_at?: string | null
          lease_token?: string | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "evolution_instance_operation_leases_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "evolution_instance_operation_leases_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evolution_instance_operation_leases_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "evolution_instance_operation_leases_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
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
        ComputedFields: never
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
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "evolution_instances_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evolution_instances_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "evolution_instances_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      expediente_json_antes_001490: {
        Row: {
          guardado_em: string
          json_antigo: NonNullable<Json>
          projecao_tabela: NonNullable<Json>
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          guardado_em?: string
          json_antigo: NonNullable<Json>
          projecao_tabela: NonNullable<Json>
          shop_id: string
        }
        Update: {
          guardado_em?: string
          json_antigo?: NonNullable<Json>
          projecao_tabela?: NonNullable<Json>
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "expediente_json_antes_001490_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "expediente_json_antes_001490_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expediente_json_antes_001490_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "expediente_json_antes_001490_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "feature_flags_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "feature_flags_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "feature_flags_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      ficha_acessos: {
        Row: {
          acao: string
          client_id: string
          created_at: string
          id: string
          papel: string
          shop_id: string
          user_id: string
          versao_id: string | null
        }
        ComputedFields: never
        Insert: {
          acao: string
          client_id: string
          created_at?: string
          id?: string
          papel: string
          shop_id: string
          user_id: string
          versao_id?: string | null
        }
        Update: {
          acao?: string
          client_id?: string
          created_at?: string
          id?: string
          papel?: string
          shop_id?: string
          user_id?: string
          versao_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ficha_acessos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "ficha_acessos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "ficha_acessos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ficha_acessos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "ficha_acessos_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "ficha_acessos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "ficha_acessos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ficha_acessos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "ficha_acessos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      ficha_config_loja: {
        Row: {
          recepcao_le: boolean
          shop_id: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          recepcao_le?: boolean
          shop_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          recepcao_le?: boolean
          shop_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ficha_config_loja_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "ficha_config_loja_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ficha_config_loja_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "ficha_config_loja_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_categories_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_categories_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_categories_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          client_package_id: string | null
          clube_periodo_id: string | null
          comanda_id: string | null
          created_at: string
          created_by: string | null
          description: string | null
          devolve_receita_id: string | null
          entry_date: string
          external_ref: string | null
          id: string
          kind: string
          pago_online_cents: number
          payment_method: string | null
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          appointment_id?: string | null
          cash_session_id?: string | null
          category_id?: string | null
          client_package_id?: string | null
          clube_periodo_id?: string | null
          comanda_id?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          devolve_receita_id?: string | null
          entry_date?: string
          external_ref?: string | null
          id?: string
          kind: string
          pago_online_cents?: number
          payment_method?: string | null
          shop_id: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          appointment_id?: string | null
          cash_session_id?: string | null
          category_id?: string | null
          client_package_id?: string | null
          clube_periodo_id?: string | null
          comanda_id?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          devolve_receita_id?: string | null
          entry_date?: string
          external_ref?: string | null
          id?: string
          kind?: string
          pago_online_cents?: number
          payment_method?: string | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "finance_entries_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_cash_session_id_fkey"
            columns: ["cash_session_id"]
            isOneToOne: false
            referencedRelation: "cash_register_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "finance_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_client_package_id_fkey"
            columns: ["client_package_id"]
            isOneToOne: false
            referencedRelation: "client_packages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_comanda_id_fkey"
            columns: ["comanda_id"]
            isOneToOne: false
            referencedRelation: "comandas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_devolve_receita_id_fkey"
            columns: ["devolve_receita_id"]
            isOneToOne: false
            referencedRelation: "finance_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_entries_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_entries_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "finance_entries_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "financial_ledger_entries_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "financial_ledger_entries_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "financial_ledger_entries_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_busy_intervals_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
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
        ComputedFields: never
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
            isOneToOne: true
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_calendar_connections_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: true
            referencedRelation: "professionals"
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_connect_invites_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_connect_invites_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "google_connect_invites_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_connect_invites_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "google_connect_invites_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      google_envios_em_voo: {
        Row: {
          id: string
          iniciado_em: string
          professional_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          iniciado_em?: string
          professional_id: string
        }
        Update: {
          id?: string
          iniciado_em?: string
          professional_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "google_envios_em_voo_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_envios_em_voo_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
        ]
      }
      google_oauth_tentativas: {
        Row: {
          convite_id: string | null
          criada_em: string
          nonce: string
          professional_id: string
        }
        ComputedFields: never
        Insert: {
          convite_id?: string | null
          criada_em?: string
          nonce: string
          professional_id: string
        }
        Update: {
          convite_id?: string | null
          criada_em?: string
          nonce?: string
          professional_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "google_oauth_tentativas_convite_id_fkey"
            columns: ["convite_id"]
            isOneToOne: false
            referencedRelation: "google_connect_invites"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_oauth_tentativas_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: true
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "google_oauth_tentativas_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: true
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
        ]
      }
      hair_profiles: {
        Row: {
          allergies: NonNullable<Json>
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
        ComputedFields: never
        Insert: {
          allergies?: NonNullable<Json>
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
          allergies?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "hair_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "hair_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hair_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "hair_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "hair_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "hair_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "hair_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "hair_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          request_hash: string | null
          reserva_dono: string | null
          response_body: Json | null
          response_status: number | null
          scope: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          expires_at?: string
          key: string
          request_hash?: string | null
          reserva_dono?: string | null
          response_body?: Json | null
          response_status?: number | null
          scope: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          key?: string
          request_hash?: string | null
          reserva_dono?: string | null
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
        ComputedFields: never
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
      indicacoes_de_salao: {
        Row: {
          cidade_nome: string
          cidade_slug: string
          contato: string | null
          contato_consentido_em: string | null
          created_at: string
          id: string
          nome_do_salao: string
          uf: string | null
        }
        ComputedFields: never
        Insert: {
          cidade_nome: string
          cidade_slug: string
          contato?: string | null
          contato_consentido_em?: string | null
          created_at?: string
          id?: string
          nome_do_salao: string
          uf?: string | null
        }
        Update: {
          cidade_nome?: string
          cidade_slug?: string
          contato?: string | null
          contato_consentido_em?: string | null
          created_at?: string
          id?: string
          nome_do_salao?: string
          uf?: string | null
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "integration_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      integration_providers: {
        Row: {
          config: NonNullable<Json>
          created_at: string
          credentials_enc: Json | null
          enabled: boolean
          id: string
          is_default: boolean
          kind: string
          last_checked_at: string | null
          last_error: string | null
          last_status: string | null
          phone_ownership_verified_at: string | null
          phone_ownership_verified_by: string | null
          phone_ownership_waba_id: string | null
          provider: string
          secret_refs: NonNullable<Json>
          shop_id: string
          updated_at: string
          usage_count: number
        }
        ComputedFields: never
        Insert: {
          config?: NonNullable<Json>
          created_at?: string
          credentials_enc?: Json | null
          enabled?: boolean
          id?: string
          is_default?: boolean
          kind: string
          last_checked_at?: string | null
          last_error?: string | null
          last_status?: string | null
          phone_ownership_verified_at?: string | null
          phone_ownership_verified_by?: string | null
          phone_ownership_waba_id?: string | null
          provider: string
          secret_refs?: NonNullable<Json>
          shop_id: string
          updated_at?: string
          usage_count?: number
        }
        Update: {
          config?: NonNullable<Json>
          created_at?: string
          credentials_enc?: Json | null
          enabled?: boolean
          id?: string
          is_default?: boolean
          kind?: string
          last_checked_at?: string | null
          last_error?: string | null
          last_status?: string | null
          phone_ownership_verified_at?: string | null
          phone_ownership_verified_by?: string | null
          phone_ownership_waba_id?: string | null
          provider?: string
          secret_refs?: NonNullable<Json>
          shop_id?: string
          updated_at?: string
          usage_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "integration_providers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_providers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "integration_providers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "integration_providers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          mapping: NonNullable<Json>
          shop_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          client_id: string
          cloned_from?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          mapping?: NonNullable<Json>
          shop_id: string
          version?: number
        }
        Update: {
          client_id?: string
          cloned_from?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          mapping?: NonNullable<Json>
          shop_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "lash_mappings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_mappings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_mappings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_mappings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_mappings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_mappings_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_mappings_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_mappings_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_mappings_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      lash_profiles: {
        Row: {
          allergies: NonNullable<Json>
          client_id: string
          created_at: string
          created_by: string | null
          id: string
          lash_condition: string | null
          notes: string | null
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          allergies?: NonNullable<Json>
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
          allergies?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          metadata: NonNullable<Json>
          notes: string | null
          recorded_by: string | null
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          appointment_id?: string | null
          client_id: string
          created_at?: string
          id?: string
          lash_mapping_id?: string | null
          metadata?: NonNullable<Json>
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
          metadata?: NonNullable<Json>
          notes?: string | null
          recorded_by?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lash_service_records_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lash_service_records_lash_mapping_id_fkey"
            columns: ["lash_mapping_id"]
            isOneToOne: false
            referencedRelation: "lash_mappings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lash_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lash_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      lgpd_pedidos_titular: {
        Row: {
          campos: string[] | null
          client_id: string | null
          conferencia: string | null
          criado_em: string
          id: string
          loja_nome: string
          motivo_recusa: string | null
          origem: string
          pela_plataforma: boolean
          plataforma_justificativa: string | null
          prazo_em: string
          respondido_em: string | null
          respondido_por: string | null
          shop_id: string | null
          status: string
          tipo: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          campos?: string[] | null
          client_id?: string | null
          conferencia?: string | null
          criado_em?: string
          id?: string
          loja_nome: string
          motivo_recusa?: string | null
          origem?: string
          pela_plataforma?: boolean
          plataforma_justificativa?: string | null
          prazo_em: string
          respondido_em?: string | null
          respondido_por?: string | null
          shop_id?: string | null
          status?: string
          tipo?: string
          user_id?: string | null
        }
        Update: {
          campos?: string[] | null
          client_id?: string | null
          conferencia?: string | null
          criado_em?: string
          id?: string
          loja_nome?: string
          motivo_recusa?: string | null
          origem?: string
          pela_plataforma?: boolean
          plataforma_justificativa?: string | null
          prazo_em?: string
          respondido_em?: string | null
          respondido_por?: string | null
          shop_id?: string | null
          status?: string
          tipo?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "lgpd_pedidos_titular_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lgpd_pedidos_titular_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lgpd_pedidos_titular_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lgpd_pedidos_titular_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lgpd_pedidos_titular_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "lgpd_pedidos_titular_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lgpd_pedidos_titular_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lgpd_pedidos_titular_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "lgpd_pedidos_titular_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_accounts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_accounts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_accounts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          idempotency_key: string | null
          notes: string | null
          pela_rpc: boolean
          points_spent: number
          reward_discount_pct: number | null
          reward_id: string
          reward_kind: string | null
          reward_service_id: string | null
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          applied_value_cents?: number
          appointment_id?: string | null
          cashback_spent_cents?: number
          client_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          idempotency_key?: string | null
          notes?: string | null
          pela_rpc?: boolean
          points_spent?: number
          reward_discount_pct?: number | null
          reward_id: string
          reward_kind?: string | null
          reward_service_id?: string | null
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
          idempotency_key?: string | null
          notes?: string | null
          pela_rpc?: boolean
          points_spent?: number
          reward_discount_pct?: number | null
          reward_id?: string
          reward_kind?: string | null
          reward_service_id?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_redemptions_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_reward_id_fkey"
            columns: ["reward_id"]
            isOneToOne: false
            referencedRelation: "loyalty_rewards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          idempotency_key: string | null
          kind: string
          min_tier: string
          name: string
          service_id: string | null
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          cost_cashback_cents?: number
          cost_points?: number
          created_at?: string
          description?: string | null
          discount_pct?: number | null
          id?: string
          idempotency_key?: string | null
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
          idempotency_key?: string | null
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
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_rewards_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_rewards_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_rewards_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_rewards_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_rewards_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_transactions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_transactions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_transactions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "loyalty_transactions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_analytics_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_analytics_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_analytics_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      marketplace_imports: {
        Row: {
          code_version: string | null
          completed_at: string | null
          conflict_rows: number
          created_at: string
          created_by: string
          duplicate_rows: number
          error_rows: number
          errors: NonNullable<Json>
          file_sha256: string | null
          filename: string
          id: string
          ignored_rows: number
          mapping: NonNullable<Json>
          source: string
          started_at: string | null
          status: string
          success_rows: number
          total_rows: number
          unchanged_rows: number
          updated_at: string
          updated_rows: number
          vertical: string
        }
        ComputedFields: never
        Insert: {
          code_version?: string | null
          completed_at?: string | null
          conflict_rows?: number
          created_at?: string
          created_by: string
          duplicate_rows?: number
          error_rows?: number
          errors?: NonNullable<Json>
          file_sha256?: string | null
          filename: string
          id?: string
          ignored_rows?: number
          mapping?: NonNullable<Json>
          source?: string
          started_at?: string | null
          status?: string
          success_rows?: number
          total_rows?: number
          unchanged_rows?: number
          updated_at?: string
          updated_rows?: number
          vertical: string
        }
        Update: {
          code_version?: string | null
          completed_at?: string | null
          conflict_rows?: number
          created_at?: string
          created_by?: string
          duplicate_rows?: number
          error_rows?: number
          errors?: NonNullable<Json>
          file_sha256?: string | null
          filename?: string
          id?: string
          ignored_rows?: number
          mapping?: NonNullable<Json>
          source?: string
          started_at?: string | null
          status?: string
          success_rows?: number
          total_rows?: number
          unchanged_rows?: number
          updated_at?: string
          updated_rows?: number
          vertical?: string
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "marketplace_leads_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "marketplace_leads_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "marketplace_leads_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "marketplace_leads_converted_appointment_id_fkey"
            columns: ["converted_appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_leads_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketplace_leads_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "marketplace_leads_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          metadata: NonNullable<Json>
          nail_service_record_id: string | null
          recorded_by: string | null
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          applied_at?: string
          client_id: string
          created_at?: string
          extension_type: string
          id?: string
          metadata?: NonNullable<Json>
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
          metadata?: NonNullable<Json>
          nail_service_record_id?: string | null
          recorded_by?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "nail_extension_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_extension_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_extension_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_extension_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_extension_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_extension_records_nail_service_record_id_fkey"
            columns: ["nail_service_record_id"]
            isOneToOne: false
            referencedRelation: "nail_service_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_extension_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_extension_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_extension_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_extension_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      nail_profiles: {
        Row: {
          allergies: NonNullable<Json>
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
        ComputedFields: never
        Insert: {
          allergies?: NonNullable<Json>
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
          allergies?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_profiles_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_profiles_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          metadata: NonNullable<Json>
          notes: string | null
          recorded_by: string | null
          service_id: string | null
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          appointment_id?: string | null
          client_id: string
          created_at?: string
          id?: string
          maintenance_due_at?: string | null
          metadata?: NonNullable<Json>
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
          metadata?: NonNullable<Json>
          notes?: string | null
          recorded_by?: string | null
          service_id?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "nail_service_records_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nail_service_records_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nail_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nail_service_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "no_show_rules_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "no_show_rules_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "no_show_rules_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nps_responses_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nps_responses_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nps_responses_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nps_responses_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nps_responses_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "nps_responses_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nps_responses_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "nps_responses_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "nps_responses_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          claim_token: string | null
          claimed_at: string | null
          confirmacao_unica: boolean
          created_at: string
          delivery_started_at: string | null
          event_id: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id: string
          last_error: string | null
          lease_expires_at: string | null
          max_attempts: number
          next_attempt_at: string | null
          payload: NonNullable<Json>
          processed_at: string | null
          status: Database["public"]["Enums"]["outbox_status"]
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          aggregate_id: string
          attempt_count?: number
          channel?: string
          claim_token?: string | null
          claimed_at?: string | null
          confirmacao_unica?: boolean
          created_at?: string
          delivery_started_at?: string | null
          event_id: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          last_error?: string | null
          lease_expires_at?: string | null
          max_attempts?: number
          next_attempt_at?: string | null
          payload?: NonNullable<Json>
          processed_at?: string | null
          status?: Database["public"]["Enums"]["outbox_status"]
          tenant_id: string
        }
        Update: {
          aggregate_id?: string
          attempt_count?: number
          channel?: string
          claim_token?: string | null
          claimed_at?: string | null
          confirmacao_unica?: boolean
          created_at?: string
          delivery_started_at?: string | null
          event_id?: string
          event_type?: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          last_error?: string | null
          lease_expires_at?: string | null
          max_attempts?: number
          next_attempt_at?: string | null
          payload?: NonNullable<Json>
          processed_at?: string | null
          status?: Database["public"]["Enums"]["outbox_status"]
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "outbox_events_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "domain_events"
            referencedColumns: ["id"]
          },
        ]
      }
      outbox_events_arquivo_b9: {
        Row: {
          aggregate_id: string
          arquivado_em: string
          attempt_count: number
          channel: string
          claim_token: string | null
          claimed_at: string | null
          confirmacao_unica: boolean
          created_at: string
          delivery_started_at: string | null
          event_id: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id: string
          last_error: string | null
          lease_expires_at: string | null
          max_attempts: number
          next_attempt_at: string | null
          payload: NonNullable<Json>
          processed_at: string | null
          status: Database["public"]["Enums"]["outbox_status"]
          tenant_id: string
        }
        ComputedFields: never
        Insert: {
          aggregate_id: string
          arquivado_em?: string
          attempt_count?: number
          channel?: string
          claim_token?: string | null
          claimed_at?: string | null
          confirmacao_unica?: boolean
          created_at?: string
          delivery_started_at?: string | null
          event_id: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          last_error?: string | null
          lease_expires_at?: string | null
          max_attempts?: number
          next_attempt_at?: string | null
          payload?: NonNullable<Json>
          processed_at?: string | null
          status?: Database["public"]["Enums"]["outbox_status"]
          tenant_id: string
        }
        Update: {
          aggregate_id?: string
          arquivado_em?: string
          attempt_count?: number
          channel?: string
          claim_token?: string | null
          claimed_at?: string | null
          confirmacao_unica?: boolean
          created_at?: string
          delivery_started_at?: string | null
          event_id?: string
          event_type?: Database["public"]["Enums"]["domain_event_type"]
          id?: string
          last_error?: string | null
          lease_expires_at?: string | null
          max_attempts?: number
          next_attempt_at?: string | null
          payload?: NonNullable<Json>
          processed_at?: string | null
          status?: Database["public"]["Enums"]["outbox_status"]
          tenant_id?: string
        }
        Relationships: []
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
        ComputedFields: never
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
          raw_payload: NonNullable<Json>
          received_at: string
          shop_id: string | null
        }
        ComputedFields: never
        Insert: {
          event_id: string
          event_type?: string | null
          id?: string
          processed_at?: string | null
          processing_error?: string | null
          processing_status?: string
          provider: string
          raw_payload?: NonNullable<Json>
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
          raw_payload?: NonNullable<Json>
          received_at?: string
          shop_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payment_provider_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_provider_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_provider_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_provider_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_refunds_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_settlements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_settlements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "payment_settlements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      pix_charges: {
        Row: {
          amount_cents: number
          ativa_ate: string | null
          ativacao_resultado: string | null
          ativado_em: string | null
          br_code: string | null
          correlation_id: string
          created_at: string
          expires_at: string | null
          gateway_charge_id: string | null
          id: string
          invalidar_na_woovi: boolean
          paid_at: string | null
          paid_at_confirmado: boolean
          plan_code: string
          qr_code_image: string | null
          shop_id: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          ativa_ate?: string | null
          ativacao_resultado?: string | null
          ativado_em?: string | null
          br_code?: string | null
          correlation_id: string
          created_at?: string
          expires_at?: string | null
          gateway_charge_id?: string | null
          id?: string
          invalidar_na_woovi?: boolean
          paid_at?: string | null
          paid_at_confirmado?: boolean
          plan_code: string
          qr_code_image?: string | null
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          ativa_ate?: string | null
          ativacao_resultado?: string | null
          ativado_em?: string | null
          br_code?: string | null
          correlation_id?: string
          created_at?: string
          expires_at?: string | null
          gateway_charge_id?: string | null
          id?: string
          invalidar_na_woovi?: boolean
          paid_at?: string | null
          paid_at_confirmado?: boolean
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "pix_charges_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pix_charges_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "pix_charges_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      plan_entitlements: {
        Row: {
          feature: string
          included: boolean
          limit_value: number | null
          promise_ref: string | null
          tier: string
          updated_at: string
          vertical: string
        }
        ComputedFields: never
        Insert: {
          feature: string
          included?: boolean
          limit_value?: number | null
          promise_ref?: string | null
          tier: string
          updated_at?: string
          vertical: string
        }
        Update: {
          feature?: string
          included?: boolean
          limit_value?: number | null
          promise_ref?: string | null
          tier?: string
          updated_at?: string
          vertical?: string
        }
        Relationships: []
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
        ComputedFields: never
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
          metadata: NonNullable<Json>
          service: string
          status: string
        }
        ComputedFields: never
        Insert: {
          checked_at?: string
          id?: string
          latency_ms?: number | null
          message?: string | null
          metadata?: NonNullable<Json>
          service: string
          status: string
        }
        Update: {
          checked_at?: string
          id?: string
          latency_ms?: number | null
          message?: string | null
          metadata?: NonNullable<Json>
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
          metadata: NonNullable<Json>
          read_at: string | null
          resolved_at: string | null
          severity: string
          source_shop_id: string | null
          title: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          kind: string
          message?: string | null
          metadata?: NonNullable<Json>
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
          metadata?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "platform_notifications_source_shop_id_fkey"
            columns: ["source_shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "platform_notifications_source_shop_id_fkey"
            columns: ["source_shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "platform_notifications_source_shop_id_fkey"
            columns: ["source_shop_id"]
            isOneToOne: false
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
          value: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          key: string
          updated_at?: string
          updated_by?: string | null
          value?: NonNullable<Json>
        }
        Update: {
          key?: string
          updated_at?: string
          updated_by?: string | null
          value?: NonNullable<Json>
        }
        Relationships: []
      }
      platform_shop_creations: {
        Row: {
          atualizado_em: string
          chave: string
          concluida_em: string | null
          criado_em: string
          criado_por: string | null
          dados: NonNullable<Json>
          dados_hash: string
          owner_email: string
          owner_id: string | null
          shop_id: string | null
          slug: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          atualizado_em?: string
          chave: string
          concluida_em?: string | null
          criado_em?: string
          criado_por?: string | null
          dados: NonNullable<Json>
          dados_hash: string
          owner_email: string
          owner_id?: string | null
          shop_id?: string | null
          slug?: string | null
          status?: string
        }
        Update: {
          atualizado_em?: string
          chave?: string
          concluida_em?: string | null
          criado_em?: string
          criado_por?: string | null
          dados?: NonNullable<Json>
          dados_hash?: string
          owner_email?: string
          owner_id?: string | null
          shop_id?: string | null
          slug?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "platform_shop_creations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "platform_shop_creations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "platform_shop_creations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "platform_shop_creations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      pre_registered_businesses: {
        Row: {
          address: string | null
          amenities: NonNullable<Json>
          bairro_busca: string | null
          catalog_classification: string
          catalog_review_notes: string | null
          catalog_reviewed_at: string | null
          catalog_reviewed_by: string | null
          catalog_visible: boolean
          cidade_busca: string | null
          city: string | null
          claimed_at: string | null
          claimed_by: string | null
          claimed_shop_id: string | null
          cnpj: string | null
          created_at: string
          description: string | null
          email: string | null
          id: string
          identity_classification: string
          import_id: string
          invite_version: number
          latitude: number | null
          legal_name: string | null
          longitude: number | null
          media: NonNullable<Json>
          name: string
          needs_owner_review: boolean
          neighborhood: string | null
          normalized_name: string
          opening_hours: NonNullable<Json>
          ownership_verification_method: string | null
          ownership_verified_at: string | null
          ownership_verified_by: string | null
          payment_methods: NonNullable<Json>
          phone: string | null
          phone_e164: string | null
          professionals: NonNullable<Json>
          provenance_reviewed_at: string | null
          provenance_reviewed_by: string | null
          provenance_status: string
          published_at: string | null
          readiness: string
          record_hash: string
          removal_requested_at: string | null
          seo_indexable: boolean
          services: NonNullable<Json>
          slug: string
          social_links: NonNullable<Json>
          source: string
          source_id: string | null
          source_payload: NonNullable<Json>
          source_url: string
          state: string | null
          status: string
          updated_at: string
          validation_issues: NonNullable<Json>
          vertical: string
          whatsapp_candidate: string | null
          whatsapp_verified: boolean
          zip: string | null
        }
        ComputedFields: never
        Insert: {
          address?: string | null
          amenities?: NonNullable<Json>
          bairro_busca?: never
          catalog_classification?: string
          catalog_review_notes?: string | null
          catalog_reviewed_at?: string | null
          catalog_reviewed_by?: string | null
          catalog_visible?: boolean
          cidade_busca?: never
          city?: string | null
          claimed_at?: string | null
          claimed_by?: string | null
          claimed_shop_id?: string | null
          cnpj?: string | null
          created_at?: string
          description?: string | null
          email?: string | null
          id?: string
          identity_classification: string
          import_id: string
          invite_version?: number
          latitude?: number | null
          legal_name?: string | null
          longitude?: number | null
          media?: NonNullable<Json>
          name: string
          needs_owner_review?: boolean
          neighborhood?: string | null
          normalized_name: string
          opening_hours?: NonNullable<Json>
          ownership_verification_method?: string | null
          ownership_verified_at?: string | null
          ownership_verified_by?: string | null
          payment_methods?: NonNullable<Json>
          phone?: string | null
          phone_e164?: string | null
          professionals?: NonNullable<Json>
          provenance_reviewed_at?: string | null
          provenance_reviewed_by?: string | null
          provenance_status?: string
          published_at?: string | null
          readiness?: string
          record_hash: string
          removal_requested_at?: string | null
          seo_indexable?: boolean
          services?: NonNullable<Json>
          slug: string
          social_links?: NonNullable<Json>
          source: string
          source_id?: string | null
          source_payload?: NonNullable<Json>
          source_url: string
          state?: string | null
          status?: string
          updated_at?: string
          validation_issues?: NonNullable<Json>
          vertical: string
          whatsapp_candidate?: string | null
          whatsapp_verified?: boolean
          zip?: string | null
        }
        Update: {
          address?: string | null
          amenities?: NonNullable<Json>
          bairro_busca?: never
          catalog_classification?: string
          catalog_review_notes?: string | null
          catalog_reviewed_at?: string | null
          catalog_reviewed_by?: string | null
          catalog_visible?: boolean
          cidade_busca?: never
          city?: string | null
          claimed_at?: string | null
          claimed_by?: string | null
          claimed_shop_id?: string | null
          cnpj?: string | null
          created_at?: string
          description?: string | null
          email?: string | null
          id?: string
          identity_classification?: string
          import_id?: string
          invite_version?: number
          latitude?: number | null
          legal_name?: string | null
          longitude?: number | null
          media?: NonNullable<Json>
          name?: string
          needs_owner_review?: boolean
          neighborhood?: string | null
          normalized_name?: string
          opening_hours?: NonNullable<Json>
          ownership_verification_method?: string | null
          ownership_verified_at?: string | null
          ownership_verified_by?: string | null
          payment_methods?: NonNullable<Json>
          phone?: string | null
          phone_e164?: string | null
          professionals?: NonNullable<Json>
          provenance_reviewed_at?: string | null
          provenance_reviewed_by?: string | null
          provenance_status?: string
          published_at?: string | null
          readiness?: string
          record_hash?: string
          removal_requested_at?: string | null
          seo_indexable?: boolean
          services?: NonNullable<Json>
          slug?: string
          social_links?: NonNullable<Json>
          source?: string
          source_id?: string | null
          source_payload?: NonNullable<Json>
          source_url?: string
          state?: string | null
          status?: string
          updated_at?: string
          validation_issues?: NonNullable<Json>
          vertical?: string
          whatsapp_candidate?: string | null
          whatsapp_verified?: boolean
          zip?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pre_registered_businesses_claimed_shop_id_fkey"
            columns: ["claimed_shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "pre_registered_businesses_claimed_shop_id_fkey"
            columns: ["claimed_shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pre_registered_businesses_claimed_shop_id_fkey"
            columns: ["claimed_shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "pre_registered_businesses_claimed_shop_id_fkey"
            columns: ["claimed_shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pre_registered_businesses_import_id_fkey"
            columns: ["import_id"]
            isOneToOne: false
            referencedRelation: "marketplace_imports"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pre_registered_businesses_import_vertical_fkey"
            columns: ["import_id", "vertical"]
            isOneToOne: false
            referencedRelation: "marketplace_imports"
            referencedColumns: ["id", "vertical"]
          },
        ]
      }
      pre_registration_claim_invites: {
        Row: {
          claim_started_at: string | null
          created_at: string
          created_by: string | null
          expires_at: string
          id: string
          opened_at: string | null
          pre_registration_id: string
          status: string
          token_hash: string
          updated_at: string
          used_at: string | null
          used_by: string | null
        }
        ComputedFields: never
        Insert: {
          claim_started_at?: string | null
          created_at?: string
          created_by?: string | null
          expires_at: string
          id?: string
          opened_at?: string | null
          pre_registration_id: string
          status?: string
          token_hash: string
          updated_at?: string
          used_at?: string | null
          used_by?: string | null
        }
        Update: {
          claim_started_at?: string | null
          created_at?: string
          created_by?: string | null
          expires_at?: string
          id?: string
          opened_at?: string | null
          pre_registration_id?: string
          status?: string
          token_hash?: string
          updated_at?: string
          used_at?: string | null
          used_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pre_registration_claim_invites_pre_registration_id_fkey"
            columns: ["pre_registration_id"]
            isOneToOne: false
            referencedRelation: "pre_registered_businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      pre_registration_claim_requests: {
        Row: {
          created_at: string
          id: string
          message: string | null
          pre_registration_id: string
          ramos: string[] | null
          requester_id: string
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          updated_at: string
          verification_method: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          message?: string | null
          pre_registration_id: string
          ramos?: string[] | null
          requester_id: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          updated_at?: string
          verification_method?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          message?: string | null
          pre_registration_id?: string
          ramos?: string[] | null
          requester_id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          updated_at?: string
          verification_method?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pre_registration_claim_requests_pre_registration_id_fkey"
            columns: ["pre_registration_id"]
            isOneToOne: false
            referencedRelation: "pre_registered_businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      pre_registration_events: {
        Row: {
          actor_id: string | null
          created_at: string
          event_type: string
          from_status: string | null
          id: number
          metadata: NonNullable<Json>
          pre_registration_id: string
          to_status: string | null
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          created_at?: string
          event_type: string
          from_status?: string | null
          id?: never
          metadata?: NonNullable<Json>
          pre_registration_id: string
          to_status?: string | null
        }
        Update: {
          actor_id?: string | null
          created_at?: string
          event_type?: string
          from_status?: string | null
          id?: never
          metadata?: NonNullable<Json>
          pre_registration_id?: string
          to_status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "pre_registration_events_pre_registration_id_fkey"
            columns: ["pre_registration_id"]
            isOneToOne: false
            referencedRelation: "pre_registered_businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      procedure_records: {
        Row: {
          appointment_id: string | null
          client_id: string
          corrige_id: string | null
          created_at: string
          id: string
          metadata: NonNullable<Json>
          motivo_correcao: string | null
          notes: string | null
          performed_at: string
          professional_id: string | null
          protocol_template_id: string | null
          recorded_by: string | null
          service_id: string | null
          session_number: number
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          appointment_id?: string | null
          client_id: string
          corrige_id?: string | null
          created_at?: string
          id?: string
          metadata?: NonNullable<Json>
          motivo_correcao?: string | null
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
          corrige_id?: string | null
          created_at?: string
          id?: string
          metadata?: NonNullable<Json>
          motivo_correcao?: string | null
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "procedure_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "procedure_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "procedure_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "procedure_records_corrige_id_fkey"
            columns: ["corrige_id"]
            isOneToOne: false
            referencedRelation: "procedure_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_protocol_template_id_fkey"
            columns: ["protocol_template_id"]
            isOneToOne: false
            referencedRelation: "protocol_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "procedure_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "procedure_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "procedure_records_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          supplier_id: string | null
          unit: string
          updated_at: string
        }
        ComputedFields: never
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
          supplier_id?: string | null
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
          supplier_id?: string | null
          unit?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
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
          contatos_importados_em: string | null
          created_at: string
          email: string | null
          error_message: string | null
          expires_at: string | null
          gcal_channel_id: string | null
          gcal_expiration: string | null
          gcal_releitura_ate: string | null
          gcal_releitura_id: string | null
          gcal_releitura_inicio: string | null
          gcal_releitura_pedida: boolean
          gcal_reler_pendente: boolean
          gcal_reler_pendente_desde: string | null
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
        ComputedFields: never
        Insert: {
          access_token?: string | null
          access_token_enc?: string | null
          calendar_id?: string | null
          calendar_name?: string | null
          contatos_importados_em?: string | null
          created_at?: string
          email?: string | null
          error_message?: string | null
          expires_at?: string | null
          gcal_channel_id?: string | null
          gcal_expiration?: string | null
          gcal_releitura_ate?: string | null
          gcal_releitura_id?: string | null
          gcal_releitura_inicio?: string | null
          gcal_releitura_pedida?: boolean
          gcal_reler_pendente?: boolean
          gcal_reler_pendente_desde?: string | null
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
          contatos_importados_em?: string | null
          created_at?: string
          email?: string | null
          error_message?: string | null
          expires_at?: string | null
          gcal_channel_id?: string | null
          gcal_expiration?: string | null
          gcal_releitura_ate?: string | null
          gcal_releitura_id?: string | null
          gcal_releitura_inicio?: string | null
          gcal_releitura_pedida?: boolean
          gcal_reler_pendente?: boolean
          gcal_reler_pendente_desde?: string | null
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
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_calendar_tokens_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
        ]
      }
      professional_regular_schedule: {
        Row: {
          end_time: string | null
          id: string
          pausa_fim: string | null
          pausa_inicio: string | null
          professional_id: string
          shop_id: string
          start_time: string | null
          trabalha: boolean | null
          weekday: number
        }
        ComputedFields: never
        Insert: {
          end_time?: string | null
          id?: string
          pausa_fim?: string | null
          pausa_inicio?: string | null
          professional_id: string
          shop_id: string
          start_time?: string | null
          trabalha?: boolean | null
          weekday: number
        }
        Update: {
          end_time?: string | null
          id?: string
          pausa_fim?: string | null
          pausa_inicio?: string | null
          professional_id?: string
          shop_id?: string
          start_time?: string | null
          trabalha?: boolean | null
          weekday?: number
        }
        Relationships: [
          {
            foreignKeyName: "professional_regular_schedule_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_regular_schedule_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      professional_services: {
        Row: {
          created_at: string
          duration_minutes: number | null
          price: number | null
          professional_id: string
          service_id: string
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          duration_minutes?: number | null
          price?: number | null
          professional_id: string
          service_id: string
          shop_id: string
        }
        Update: {
          created_at?: string
          duration_minutes?: number | null
          price?: number | null
          professional_id?: string
          service_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "professional_services_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professional_services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professional_services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          foto_cliente_caminho: string | null
          foto_cliente_em: string | null
          foto_pasta_publica: string | null
          foto_profissional_caminho: string | null
          foto_profissional_em: string | null
          foto_reserva: string | null
          foto_reserva_ate: string | null
          full_name: string | null
          id: string
          locale: string
          notification_preferences: NonNullable<Json>
          phone: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          created_at?: string
          foto_cliente_caminho?: string | null
          foto_cliente_em?: string | null
          foto_pasta_publica?: string | null
          foto_profissional_caminho?: string | null
          foto_profissional_em?: string | null
          foto_reserva?: string | null
          foto_reserva_ate?: string | null
          full_name?: string | null
          id: string
          locale?: string
          notification_preferences?: NonNullable<Json>
          phone?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          foto_cliente_caminho?: string | null
          foto_cliente_em?: string | null
          foto_pasta_publica?: string | null
          foto_profissional_caminho?: string | null
          foto_profissional_em?: string | null
          foto_reserva?: string | null
          foto_reserva_ate?: string | null
          full_name?: string | null
          id?: string
          locale?: string
          notification_preferences?: NonNullable<Json>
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
          steps_completed: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          executed_at?: string
          executed_by?: string | null
          id?: string
          notes?: string | null
          procedure_record_id: string
          protocol_template_id?: string | null
          shop_id: string
          steps_completed?: NonNullable<Json>
        }
        Update: {
          executed_at?: string
          executed_by?: string | null
          id?: string
          notes?: string | null
          procedure_record_id?: string
          protocol_template_id?: string | null
          shop_id?: string
          steps_completed?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "protocol_executions_procedure_record_id_fkey"
            columns: ["procedure_record_id"]
            isOneToOne: false
            referencedRelation: "procedure_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "protocol_executions_protocol_template_id_fkey"
            columns: ["protocol_template_id"]
            isOneToOne: false
            referencedRelation: "protocol_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "protocol_executions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_executions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "protocol_executions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_executions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          steps: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          category?: string | null
          created_at?: string
          id?: string
          name: string
          shop_id: string
          steps?: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          active?: boolean
          category?: string | null
          created_at?: string
          id?: string
          name?: string
          shop_id?: string
          steps?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "protocol_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "protocol_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "protocol_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          payload: NonNullable<Json>
          service: string
          shop_id: string | null
          source: string | null
        }
        ComputedFields: never
        Insert: {
          cache_key: string
          created_at?: string
          expires_at: string
          hits?: number
          id?: string
          last_hit_at?: string | null
          payload: NonNullable<Json>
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
          payload?: NonNullable<Json>
          service?: string
          shop_id?: string | null
          source?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "public_services_cache_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "public_services_cache_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "public_services_cache_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "public_services_cache_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "push_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "push_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "push_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      rate_limit_buckets: {
        Row: {
          count: number
          expira_em: string | null
          key: string
          updated_at: string
          window_start: string
        }
        ComputedFields: never
        Insert: {
          count?: number
          expira_em?: string | null
          key: string
          updated_at?: string
          window_start?: string
        }
        Update: {
          count?: number
          expira_em?: string | null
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
          link_code: string | null
          reason: string | null
          recommended_for: string
          reserved_until: string | null
          send_reason: string | null
          send_started_at: string | null
          send_state: string
          shop_id: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          appointment_id?: string | null
          client_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          link_code?: string | null
          reason?: string | null
          recommended_for: string
          reserved_until?: string | null
          send_reason?: string | null
          send_started_at?: string | null
          send_state?: string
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
          link_code?: string | null
          reason?: string | null
          recommended_for?: string
          reserved_until?: string | null
          send_reason?: string | null
          send_started_at?: string | null
          send_state?: string
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "recommended_returns_appointment_id_fkey"
            columns: ["appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recommended_returns_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recommended_returns_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recommended_returns_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recommended_returns_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recommended_returns_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recommended_returns_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recommended_returns_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recommended_returns_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recommended_returns_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recovery_log_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recovery_log_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recovery_log_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recovery_log_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recovery_log_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "recovery_log_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recovery_log_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recovery_log_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "recovery_log_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_referred_client_id_fkey"
            columns: ["referred_client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referred_client_id_fkey"
            columns: ["referred_client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referred_client_id_fkey"
            columns: ["referred_client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_referred_client_id_fkey"
            columns: ["referred_client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referred_client_id_fkey"
            columns: ["referred_client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referrer_client_id_fkey"
            columns: ["referrer_client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referrer_client_id_fkey"
            columns: ["referrer_client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referrer_client_id_fkey"
            columns: ["referrer_client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_referrer_client_id_fkey"
            columns: ["referrer_client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_referrer_client_id_fkey"
            columns: ["referrer_client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "referrals_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "referrals_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "referrals_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "shop_reviews"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_notifications_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "review_notifications_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "review_notifications_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "review_notifications_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_categories_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_categories_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_categories_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "v_low_stock"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_consumption_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_consumption_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_consumption_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          intervalo_minimo_dias: number | null
          name: string
          price_cents: number
          service_ids: string[]
          shop_id: string
          total_sessions: number
          updated_at: string
          validity_days: number | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          description?: string | null
          id?: string
          intervalo_minimo_dias?: number | null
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
          intervalo_minimo_dias?: number | null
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_packages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_packages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "service_packages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          preco_tipo: string
          price: number
          public_visible: boolean
          return_after_days: number | null
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          buffer_minutes?: number
          category?: string | null
          commission_pct?: number | null
          created_at?: string
          duration_minutes?: number
          id?: string
          name: string
          preco_tipo?: string
          price?: number
          public_visible?: boolean
          return_after_days?: number | null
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
          preco_tipo?: string
          price?: number
          public_visible?: boolean
          return_after_days?: number | null
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_claim_invites_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_claim_invites_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_claim_invites_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_members_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_members_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_members_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_news_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_news_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_news_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_onboarding_state: {
        Row: {
          business_segments: string[] | null
          completed_at: string | null
          completed_steps: NonNullable<Json>
          created_at: string
          current_step: string
          integrations_state: NonNullable<Json>
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          business_segments?: string[] | null
          completed_at?: string | null
          completed_steps?: NonNullable<Json>
          created_at?: string
          current_step?: string
          integrations_state?: NonNullable<Json>
          shop_id: string
          updated_at?: string
        }
        Update: {
          business_segments?: string[] | null
          completed_at?: string | null
          completed_steps?: NonNullable<Json>
          created_at?: string
          current_step?: string
          integrations_state?: NonNullable<Json>
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_onboarding_state_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_onboarding_state_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_onboarding_state_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_onboarding_state_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_photos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_portfolio_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_portfolio_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_portfolio_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_promotions: {
        Row: {
          active: boolean
          created_at: string
          ends_on: string | null
          id: string
          kind: string
          name: string
          service_ids: string[]
          shop_id: string
          starts_on: string | null
          updated_at: string
          value: number
          weekdays: number[]
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          ends_on?: string | null
          id?: string
          kind?: string
          name: string
          service_ids?: string[]
          shop_id: string
          starts_on?: string | null
          updated_at?: string
          value: number
          weekdays?: number[]
        }
        Update: {
          active?: boolean
          created_at?: string
          ends_on?: string | null
          id?: string
          kind?: string
          name?: string
          service_ids?: string[]
          shop_id?: string
          starts_on?: string | null
          updated_at?: string
          value?: number
          weekdays?: number[]
        }
        Relationships: [
          {
            foreignKeyName: "shop_promotions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_promotions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_promotions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_promotions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_reviews_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_reviews_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_reviews_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_secrets_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shop_secrets_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_secrets_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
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
          amenities: NonNullable<Json>
          automations: NonNullable<Json>
          booking_start_with_professional: boolean
          bookings_enabled: boolean
          branding: Json | null
          business_hours: Json | null
          business_type: string
          cashback_pct: number
          cidade_busca: string | null
          city: string | null
          claim_status: string
          claimed_at: string | null
          cnpj: string | null
          codigo_ibge: number | null
          comissao_em_pacote: boolean
          cover_url: string | null
          created_at: string
          description: string | null
          email: string | null
          excesso_avisado_em: string | null
          facebook_url: string | null
          fuso_confirmado_em: string | null
          fuso_escolhido: string | null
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
          oculta_em: string | null
          onboarding_completed_at: string | null
          owner_id: string
          payment_methods: string[]
          phone: string | null
          photo_status: string
          plan: string
          plan_cycle: string | null
          plan_estado_versao: string | null
          plan_expires_at: string | null
          plan_origem: string | null
          plan_status: string
          primary_color: string | null
          primary_image_type: string
          profissional_atende_sem_hora: boolean
          profissional_atraso: boolean
          profissional_folga: boolean
          profissional_pausa: boolean
          public_domain: string | null
          ramos: string[]
          ramos_a_confirmar: boolean
          rating: number | null
          recepcao_vende_pacote: boolean
          seo_indexable: boolean
          slug: string
          source: string | null
          source_platform: string | null
          source_url: string | null
          state: string | null
          suspensa_em: string | null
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
        ComputedFields: never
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
          amenities?: NonNullable<Json>
          automations?: NonNullable<Json>
          booking_start_with_professional?: boolean
          bookings_enabled?: boolean
          branding?: Json | null
          business_hours?: Json | null
          business_type?: string
          cashback_pct?: number
          cidade_busca?: never
          city?: string | null
          claim_status?: string
          claimed_at?: string | null
          cnpj?: string | null
          codigo_ibge?: number | null
          comissao_em_pacote?: boolean
          cover_url?: string | null
          created_at?: string
          description?: string | null
          email?: string | null
          excesso_avisado_em?: string | null
          facebook_url?: string | null
          fuso_confirmado_em?: string | null
          fuso_escolhido?: string | null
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
          oculta_em?: string | null
          onboarding_completed_at?: string | null
          owner_id: string
          payment_methods?: string[]
          phone?: string | null
          photo_status?: string
          plan?: string
          plan_cycle?: string | null
          plan_estado_versao?: string | null
          plan_expires_at?: string | null
          plan_origem?: string | null
          plan_status?: string
          primary_color?: string | null
          primary_image_type?: string
          profissional_atende_sem_hora?: boolean
          profissional_atraso?: boolean
          profissional_folga?: boolean
          profissional_pausa?: boolean
          public_domain?: string | null
          ramos: string[]
          ramos_a_confirmar?: boolean
          rating?: number | null
          recepcao_vende_pacote?: boolean
          seo_indexable?: boolean
          slug: string
          source?: string | null
          source_platform?: string | null
          source_url?: string | null
          state?: string | null
          suspensa_em?: string | null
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
          amenities?: NonNullable<Json>
          automations?: NonNullable<Json>
          booking_start_with_professional?: boolean
          bookings_enabled?: boolean
          branding?: Json | null
          business_hours?: Json | null
          business_type?: string
          cashback_pct?: number
          cidade_busca?: never
          city?: string | null
          claim_status?: string
          claimed_at?: string | null
          cnpj?: string | null
          codigo_ibge?: number | null
          comissao_em_pacote?: boolean
          cover_url?: string | null
          created_at?: string
          description?: string | null
          email?: string | null
          excesso_avisado_em?: string | null
          facebook_url?: string | null
          fuso_confirmado_em?: string | null
          fuso_escolhido?: string | null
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
          oculta_em?: string | null
          onboarding_completed_at?: string | null
          owner_id?: string
          payment_methods?: string[]
          phone?: string | null
          photo_status?: string
          plan?: string
          plan_cycle?: string | null
          plan_estado_versao?: string | null
          plan_expires_at?: string | null
          plan_origem?: string | null
          plan_status?: string
          primary_color?: string | null
          primary_image_type?: string
          profissional_atende_sem_hora?: boolean
          profissional_atraso?: boolean
          profissional_folga?: boolean
          profissional_pausa?: boolean
          public_domain?: string | null
          ramos?: string[]
          ramos_a_confirmar?: boolean
          rating?: number | null
          recepcao_vende_pacote?: boolean
          seo_indexable?: boolean
          slug?: string
          source?: string | null
          source_platform?: string | null
          source_url?: string | null
          state?: string | null
          suspensa_em?: string | null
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
        Relationships: [
          {
            foreignKeyName: "shops_codigo_ibge_fkey"
            columns: ["codigo_ibge"]
            isOneToOne: false
            referencedRelation: "brizu_municipios"
            referencedColumns: ["codigo_ibge"]
          },
        ]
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
        ComputedFields: never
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
        ComputedFields: never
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
            isOneToOne: false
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
          payload: NonNullable<Json>
          result: Json | null
          shop_id: string
          status: string
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          appointment_id?: string | null
          created_at?: string
          created_by?: string | null
          customer_id?: string | null
          executed_at?: string | null
          id?: string
          kind: string
          payload?: NonNullable<Json>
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
          payload?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_actions_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "sofia_actions_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "sofia_actions_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_actions_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "sofia_actions_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "sofia_actions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_actions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_actions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_actions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          params: NonNullable<Json>
          persona: string
          result: Json | null
          shop_id: string | null
          status: string
          thread_id: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          created_at?: string
          error_message?: string | null
          id?: string
          params?: NonNullable<Json>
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
          params?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_audit_log_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_audit_log_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_audit_log_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_audit_log_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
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
        ComputedFields: never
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
      sofia_dispatch_outbox: {
        Row: {
          acao_feita_em: string | null
          attempts: number
          conversation_id: string
          created_at: string
          dispatched_at: string | null
          enviando_desde: string | null
          envio_mensagem_id: string | null
          envio_token: string | null
          event_type: string
          id: string
          idempotency_key: string
          last_error: string | null
          lock_token: string | null
          locked_at: string | null
          max_attempts: number
          message_id: string
          next_attempt_at: string | null
          payload: NonNullable<Json>
          shop_id: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          acao_feita_em?: string | null
          attempts?: number
          conversation_id: string
          created_at?: string
          dispatched_at?: string | null
          enviando_desde?: string | null
          envio_mensagem_id?: string | null
          envio_token?: string | null
          event_type?: string
          id?: string
          idempotency_key: string
          last_error?: string | null
          lock_token?: string | null
          locked_at?: string | null
          max_attempts?: number
          message_id: string
          next_attempt_at?: string | null
          payload: NonNullable<Json>
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          acao_feita_em?: string | null
          attempts?: number
          conversation_id?: string
          created_at?: string
          dispatched_at?: string | null
          enviando_desde?: string | null
          envio_mensagem_id?: string | null
          envio_token?: string | null
          event_type?: string
          id?: string
          idempotency_key?: string
          last_error?: string | null
          lock_token?: string | null
          locked_at?: string | null
          max_attempts?: number
          message_id?: string
          next_attempt_at?: string | null
          payload?: NonNullable<Json>
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sofia_dispatch_outbox_message_tenant_fkey"
            columns: ["message_id", "conversation_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_messages"
            referencedColumns: ["id", "conversation_id", "shop_id"]
          },
          {
            foreignKeyName: "sofia_dispatch_outbox_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_dispatch_outbox_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_dispatch_outbox_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_dispatch_outbox_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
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
        ComputedFields: never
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
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_global_config_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_global_config_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_global_config_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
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
        ComputedFields: never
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
          parts: NonNullable<Json>
          role: string
          thread_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          parts?: NonNullable<Json>
          role: string
          thread_id: string
        }
        Update: {
          created_at?: string
          id?: string
          parts?: NonNullable<Json>
          role?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sofia_messages_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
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
        ComputedFields: never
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
        ComputedFields: never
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
        ComputedFields: never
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
        ComputedFields: never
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
      sofia_reserva_da_mensagem: {
        Row: {
          appointment_id: string
          created_at: string
          execucao_criacao: string
          execucao_ultima: string
          id: string
          message_id: string
          ordinal: number
          pacote_consumido: boolean
          pacote_erro: string | null
          pessoa: string | null
          professional_id: string | null
          service_id: string
          sessoes_restantes: number | null
          shop_id: string
          starts_at: string
        }
        ComputedFields: never
        Insert: {
          appointment_id: string
          created_at?: string
          execucao_criacao: string
          execucao_ultima: string
          id?: string
          message_id: string
          ordinal: number
          pacote_consumido?: boolean
          pacote_erro?: string | null
          pessoa?: string | null
          professional_id?: string | null
          service_id: string
          sessoes_restantes?: number | null
          shop_id: string
          starts_at: string
        }
        Update: {
          appointment_id?: string
          created_at?: string
          execucao_criacao?: string
          execucao_ultima?: string
          id?: string
          message_id?: string
          ordinal?: number
          pacote_consumido?: boolean
          pacote_erro?: string | null
          pessoa?: string | null
          professional_id?: string | null
          service_id?: string
          sessoes_restantes?: number | null
          shop_id?: string
          starts_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sofia_reserva_da_mensagem_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_reserva_da_mensagem_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_reserva_da_mensagem_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_reserva_da_mensagem_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_reserva_da_mensagem_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      sofia_return_drift_snapshots: {
        Row: {
          average_error_days: number | null
          by_urgency: NonNullable<Json>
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
        ComputedFields: never
        Insert: {
          average_error_days?: number | null
          by_urgency?: NonNullable<Json>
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
          by_urgency?: NonNullable<Json>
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
        ComputedFields: never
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_threads_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sofia_threads_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sofia_threads_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          idempotency_fingerprint: string | null
          idempotency_key: string | null
          kind: string
          product_id: string
          quantity: number
          reason: string | null
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          comanda_id?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          idempotency_fingerprint?: string | null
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
          idempotency_fingerprint?: string | null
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
            isOneToOne: false
            referencedRelation: "comandas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "v_low_stock"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stock_movements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stock_movements_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      stripe_subscriptions: {
        Row: {
          cancel_at_period_end: boolean | null
          consultado_em: string | null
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
        ComputedFields: never
        Insert: {
          cancel_at_period_end?: boolean | null
          consultado_em?: string | null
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
          consultado_em?: string | null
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stripe_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stripe_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stripe_subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          metadata: NonNullable<Json>
          new_plan: string
          old_plan: string | null
          reason: string | null
          shop_id: string
          source: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          action: string
          active?: boolean
          amount_cents?: number
          created_at?: string
          expires_at?: string | null
          granted_at?: string
          granted_by: string
          id?: string
          metadata?: NonNullable<Json>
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
          metadata?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_overrides_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscription_overrides_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_overrides_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      subscription_plans: {
        Row: {
          active: boolean
          benefits: NonNullable<Json>
          billing_cycle: string
          created_at: string
          description: string | null
          id: string
          name: string
          price_cents: number
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          benefits?: NonNullable<Json>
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
          benefits?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_plans_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscription_plans_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscription_plans_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      subscriptions: {
        Row: {
          acaba_em: string | null
          ancora: string | null
          benefits_snapshot: NonNullable<Json>
          canceled_at: string | null
          client_id: string
          created_at: string
          cycle: string
          encerramento_cents: number | null
          encerramento_id: string | null
          id: string
          next_billing_at: string | null
          payment_provider: string
          plan_id: string | null
          plan_name: string
          price: number
          price_cents: number
          shop_id: string
          started_at: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          acaba_em?: string | null
          ancora?: string | null
          benefits_snapshot?: NonNullable<Json>
          canceled_at?: string | null
          client_id: string
          created_at?: string
          cycle?: string
          encerramento_cents?: number | null
          encerramento_id?: string | null
          id?: string
          next_billing_at?: string | null
          payment_provider?: string
          plan_id?: string | null
          plan_name: string
          price?: number
          price_cents?: number
          shop_id: string
          started_at?: string
          status?: string
          updated_at?: string
        }
        Update: {
          acaba_em?: string | null
          ancora?: string | null
          benefits_snapshot?: NonNullable<Json>
          canceled_at?: string | null
          client_id?: string
          created_at?: string
          cycle?: string
          encerramento_cents?: number | null
          encerramento_id?: string | null
          id?: string
          next_billing_at?: string | null
          payment_provider?: string
          plan_id?: string | null
          plan_name?: string
          price?: number
          price_cents?: number
          shop_id?: string
          started_at?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscriptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "subscriptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "subscriptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscriptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "subscriptions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "subscriptions_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "subscription_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "subscriptions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "support_departments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "support_departments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "support_departments_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_credentials_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_credentials_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_credentials_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          stripe_account_api: string | null
          stripe_connected_account_id: string | null
          stripe_details_submitted_at: string | null
          stripe_onboarding_returned: boolean
          stripe_status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          card_enabled?: boolean
          created_at?: string
          deposit_type?: string | null
          deposit_value?: number | null
          pay_at_venue_enabled?: boolean
          pix_enabled?: boolean
          policy_type?: string
          shop_id: string
          stripe_account_api?: string | null
          stripe_connected_account_id?: string | null
          stripe_details_submitted_at?: string | null
          stripe_onboarding_returned?: boolean
          stripe_status?: string
          updated_at?: string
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
          stripe_account_api?: string | null
          stripe_connected_account_id?: string | null
          stripe_details_submitted_at?: string | null
          stripe_onboarding_returned?: boolean
          stripe_status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_payment_accounts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_payment_accounts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_payment_accounts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "tenant_payment_accounts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "user_messages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_messages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "user_messages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
        ComputedFields: never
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
          finalidade: string
          id: string
          phone: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          code_hash: string
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          finalidade?: string
          id?: string
          phone: string
        }
        Update: {
          attempts?: number
          code_hash?: string
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          finalidade?: string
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "webhook_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "webhook_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "webhook_events_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_audit_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_auto_replies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_auto_replies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_auto_replies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_auto_replies_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_campaign_delivery_reconciliations: {
        Row: {
          campaign_id: string
          created_at: string
          evidence: string
          id: string
          outbox_event_id: string
          provider_reference: string | null
          recipient_id: string
          resolution: string
          resolved_by: string
          shop_id: string
        }
        ComputedFields: never
        Insert: {
          campaign_id: string
          created_at?: string
          evidence: string
          id?: string
          outbox_event_id: string
          provider_reference?: string | null
          recipient_id: string
          resolution: string
          resolved_by: string
          shop_id: string
        }
        Update: {
          campaign_id?: string
          created_at?: string
          evidence?: string
          id?: string
          outbox_event_id?: string
          provider_reference?: string | null
          recipient_id?: string
          resolution?: string
          resolved_by?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_campaign_delivery_reconciliations_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_delivery_reconciliations_outbox_event_id_fkey"
            columns: ["outbox_event_id"]
            isOneToOne: false
            referencedRelation: "outbox_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_delivery_reconciliations_recipient_id_fkey"
            columns: ["recipient_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_campaign_recipients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_delivery_reconciliations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_delivery_reconciliations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_delivery_reconciliations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_delivery_reconciliations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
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
          external_id: string | null
          id: string
          outbox_event_id: string | null
          phone: string
          sent_at: string | null
          shop_id: string
          status: string
        }
        ComputedFields: never
        Insert: {
          campaign_id: string
          client_id?: string | null
          created_at?: string
          error?: string | null
          external_id?: string | null
          id?: string
          outbox_event_id?: string | null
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
          external_id?: string | null
          id?: string
          outbox_event_id?: string | null
          phone?: string
          sent_at?: string | null
          shop_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_campaign_recipients_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_outbox_event_id_fkey"
            columns: ["outbox_event_id"]
            isOneToOne: false
            referencedRelation: "outbox_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaign_recipients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          segment_filter: NonNullable<Json>
          sent_count: number
          shop_id: string
          started_at: string | null
          status: string
          total_recipients: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          failed_count?: number
          id?: string
          message: string
          name: string
          scheduled_at?: string | null
          segment_filter?: NonNullable<Json>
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
          segment_filter?: NonNullable<Json>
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaigns_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_campaigns_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_campaigns_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
          aviso_para_equipe: string | null
          aviso_para_equipe_em: string | null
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
          segurar_ate: string | null
          shop_id: string
          status: string
          tags: string[] | null
          unread_count: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          ai_last_analyzed_at?: string | null
          ai_memory_summary?: string | null
          ai_paused_until?: string | null
          ai_score?: number | null
          ai_temperature?: string | null
          ai_tier?: string | null
          assigned_professional_id?: string | null
          assigned_to?: string | null
          aviso_para_equipe?: string | null
          aviso_para_equipe_em?: string | null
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
          segurar_ate?: string | null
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
          aviso_para_equipe?: string | null
          aviso_para_equipe_em?: string | null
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
          segurar_ate?: string | null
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
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_assigned_professional_id_fkey"
            columns: ["assigned_professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "support_departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_conversations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_delivery_outbox: {
        Row: {
          attempts: number
          body: string
          conversation_id: string
          created_at: string
          delivered_at: string | null
          id: string
          last_error: string | null
          lock_token: string | null
          locked_at: string | null
          max_attempts: number
          message_id: string
          next_attempt_at: string | null
          phone: string
          provider_external_id: string | null
          shop_id: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          body: string
          conversation_id: string
          created_at?: string
          delivered_at?: string | null
          id?: string
          last_error?: string | null
          lock_token?: string | null
          locked_at?: string | null
          max_attempts?: number
          message_id: string
          next_attempt_at?: string | null
          phone: string
          provider_external_id?: string | null
          shop_id: string
          status?: string
          updated_at?: string
        }
        Update: {
          attempts?: number
          body?: string
          conversation_id?: string
          created_at?: string
          delivered_at?: string | null
          id?: string
          last_error?: string | null
          lock_token?: string | null
          locked_at?: string | null
          max_attempts?: number
          message_id?: string
          next_attempt_at?: string | null
          phone?: string
          provider_external_id?: string | null
          shop_id?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_delivery_outbox_message_tenant_fkey"
            columns: ["message_id", "conversation_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_messages"
            referencedColumns: ["id", "conversation_id", "shop_id"]
          },
          {
            foreignKeyName: "whatsapp_delivery_outbox_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_delivery_outbox_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_delivery_outbox_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_delivery_outbox_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_media_pedidos: {
        Row: {
          conversation_id: string
          created_at: string
          criado_por: string
          estado: string
          file_name: string
          id: string
          media_type: string
          mime_type: string
          reenvio: number
          sha256_original: string
          shop_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          conversation_id: string
          created_at?: string
          criado_por: string
          estado?: string
          file_name: string
          id?: string
          media_type: string
          mime_type: string
          reenvio?: number
          sha256_original: string
          shop_id: string
          updated_at?: string
        }
        Update: {
          conversation_id?: string
          created_at?: string
          criado_por?: string
          estado?: string
          file_name?: string
          id?: string
          media_type?: string
          mime_type?: string
          reenvio?: number
          sha256_original?: string
          shop_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_media_pedidos_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_media_pedidos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_media_pedidos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_media_pedidos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_media_pedidos_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "whatsapp_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_message_logs_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_messages: {
        Row: {
          apagada_em: string | null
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
        ComputedFields: never
        Insert: {
          apagada_em?: string | null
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
          apagada_em?: string | null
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
            isOneToOne: false
            referencedRelation: "whatsapp_conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_messages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_messages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_messages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_messages_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "whatsapp_templates_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      barber_catalog_profiles: {
        Row: {
          address: string | null
          amenities: Json | null
          booking_enabled: boolean | null
          city: string | null
          claim_state: string | null
          description: string | null
          facebook_url: string | null
          image_path: string | null
          instagram_url: string | null
          latitude: number | null
          longitude: number | null
          name: string | null
          neighborhood: string | null
          opening_hours: Json | null
          payment_methods: Json | null
          phone: string | null
          pre_registration_id: string | null
          professionals: Json | null
          profile_id: string | null
          published: boolean | null
          seo_indexable: boolean | null
          services: Json | null
          shop_id: string | null
          slug: string | null
          social_links: Json | null
          source_kind: string | null
          state: string | null
          tiktok_url: string | null
          updated_at: string | null
          website_url: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      barber_catalog_profiles_scoped: {
        Row: {
          address: string | null
          amenities: Json | null
          bairro_busca: string | null
          booking_enabled: boolean | null
          cidade_busca: string | null
          city: string | null
          claim_state: string | null
          description: string | null
          facebook_url: string | null
          image_path: string | null
          instagram_url: string | null
          latitude: number | null
          longitude: number | null
          name: string | null
          neighborhood: string | null
          opening_hours: Json | null
          payment_methods: Json | null
          phone: string | null
          pre_registration_id: string | null
          professionals: Json | null
          profile_id: string | null
          published: boolean | null
          ramos: string[] | null
          seo_indexable: boolean | null
          services: Json | null
          shop_id: string | null
          slug: string | null
          social_links: Json | null
          source_kind: string | null
          state: string | null
          tiktok_url: string | null
          updated_at: string | null
          website_url: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      barber_marketplace_shop_stats: {
        Row: {
          avg_rating: number | null
          reviews_count: number | null
          shop_id: string | null
          slug: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      barber_marketplace_shops: {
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
        ComputedFields: never
        Relationships: []
      }
      barber_public_professionals: {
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
        ComputedFields: never
        Relationships: []
      }
      barber_public_services: {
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
        ComputedFields: never
        Relationships: []
      }
      beauty_marketplace_shop_stats: {
        Row: {
          avg_rating: number | null
          reviews_count: number | null
          shop_id: string | null
          slug: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      beauty_marketplace_shops: {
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
        ComputedFields: never
        Relationships: []
      }
      beauty_public_professionals: {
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
        ComputedFields: never
        Relationships: []
      }
      beauty_public_services: {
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
        ComputedFields: never
        Relationships: []
      }
      birthday_clients_today: {
        Row: {
          birthday: string | null
          client_id: string | null
          name: string | null
          phone: string | null
          shop_id: string | null
        }
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      blog_public_categories: {
        Row: {
          brand: string | null
          id: string | null
          name: string | null
          slug: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      blog_public_posts: {
        Row: {
          author_name: string | null
          brand: string | null
          canonical_url: string | null
          category: Json | null
          category_id: string | null
          content_md: string | null
          cover_alt: string | null
          cover_url: string | null
          excerpt: string | null
          id: string | null
          og_image_url: string | null
          published_at: string | null
          reading_minutes: number | null
          seo_description: string | null
          seo_title: string | null
          slug: string | null
          status: string | null
          tags: Json | null
          title: string | null
          updated_at: string | null
        }
        ComputedFields: never
        Relationships: []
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
        ComputedFields: never
        Relationships: []
      }
      client_booked_professionals: {
        Row: {
          id: string | null
          name: string | null
          shop_id: string | null
        }
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "professionals_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "services_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      client_booked_shops: {
        Row: {
          id: string | null
          name: string | null
          timezone: string | null
        }
        ComputedFields: never
        Insert: {
          id?: string | null
          name?: string | null
          timezone?: string | null
        }
        Update: {
          id?: string | null
          name?: string | null
          timezone?: string | null
        }
        Relationships: []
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
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
        Relationships: [
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "clients_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      fila_de_espera: {
        Row: {
          client_id: string | null
          created_at: string | null
          id: string | null
          notes: string | null
          offered_appointment_id: string | null
          offered_at: string | null
          pedido_por: string | null
          professional_id: string | null
          service_id: string | null
          shop_id: string | null
          status: string | null
          updated_at: string | null
          window_end: string | null
          window_start: string | null
        }
        ComputedFields: never
        Insert: {
          client_id?: string | null
          created_at?: string | null
          id?: string | null
          notes?: never
          offered_appointment_id?: string | null
          offered_at?: string | null
          pedido_por?: string | null
          professional_id?: string | null
          service_id?: string | null
          shop_id?: string | null
          status?: string | null
          updated_at?: string | null
          window_end?: string | null
          window_start?: string | null
        }
        Update: {
          client_id?: string | null
          created_at?: string | null
          id?: string | null
          notes?: never
          offered_appointment_id?: string | null
          offered_at?: string | null
          pedido_por?: string | null
          professional_id?: string | null
          service_id?: string | null
          shop_id?: string | null
          status?: string | null
          updated_at?: string | null
          window_end?: string | null
          window_start?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "birthday_clients_today"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client_intelligence"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_360"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customer_churn_score"
            referencedColumns: ["client_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_offered_appointment_id_fkey"
            columns: ["offered_appointment_id"]
            isOneToOne: false
            referencedRelation: "appointments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "client_booked_professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "client_booked_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "barber_waiting_list_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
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
        ComputedFields: never
        Relationships: []
      }
      marketplace_shop_stats: {
        Row: {
          avg_rating: number | null
          reviews_count: number | null
          shop_id: string | null
          slug: string | null
        }
        ComputedFields: never
        Relationships: []
      }
      marketplace_shops: {
        Row: {
          address: string | null
          amenities: Json | null
          booking_start_with_professional: boolean | null
          branding: Json | null
          business_hours: Json | null
          business_type: string | null
          city: string | null
          city_slug: string | null
          cover_url: string | null
          created_at: string | null
          description: string | null
          destaque_posicao: number | null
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
          ramos: string[] | null
          seo_indexable: boolean | null
          slug: string | null
          state: string | null
          tiktok_url: string | null
          updated_at: string | null
          website_url: string | null
          whatsapp_status: string | null
          zip: string | null
        }
        ComputedFields: never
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
        ComputedFields: never
        Relationships: []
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
        ComputedFields: never
        Relationships: []
      }
      public_professionals: {
        Row: {
          active: boolean | null
          created_at: string | null
          foto_propria: string | null
          id: string | null
          name: string | null
          photo_url: string | null
          shop_id: string | null
          specialty: string | null
          updated_at: string | null
        }
        ComputedFields: never
        Relationships: []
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
        ComputedFields: never
        Relationships: []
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
        ComputedFields: never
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
        ComputedFields: never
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
            isOneToOne: false
            referencedRelation: "business_health_score"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "client_booked_shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "marketplace_ranking"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      abrir_pedido_de_midia_whatsapp: {
        Args: {
          _conversation_id: string
          _de_novo?: boolean
          _file_name: string
          _media_type: string
          _mime_type: string
          _sha256: string
        }
        Returns: {
          impressao: string
          nome_do_arquivo: string
          novo: boolean
          pedido_estado: string
          pedido_id: string
          tipo_midia: string
          tipo_mime: string
        }[]
      }
      apply_consumption_for_appointment: {
        Args: { _appointment_id: string }
        Returns: {
          consumptions_created: number
          stock_movements_created: number
        }[]
      }
      apply_evolution_status_probe: {
        Args: {
          _generation: number
          _instance_name: string
          _shop_id: string
          _status: string
        }
        Returns: Json
      }
      assume_conversation: {
        Args: { _conversation_id: string }
        Returns: undefined
      }
      auto_resume_sofia_conversations: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      aviso_senha_redefinida: {
        Args: { _marcar_visto?: boolean }
        Returns: boolean
      }
      baixar_limpeza_de_fotos: {
        Args: { _feita: boolean; _user_id: string }
        Returns: boolean
      }
      barber_catalog_metrics: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      barber_onboarding_readiness: {
        Args: { _shop_id: string }
        Returns: {
          missing: string[]
          ready: boolean
        }[]
      }
      beauty_onboarding_readiness: {
        Args: { _shop_id: string }
        Returns: {
          missing: string[]
          ready: boolean
        }[]
      }
      beauty_team_has_dependencies: {
        Args: { _ids: string[]; _shop_id: string }
        Returns: boolean
      }
      book_appointment_admin: {
        Args: {
          _client_id: string
          _confirmar_expediente?: boolean
          _confirmar_google?: boolean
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
      book_appointment_admin_authorized: {
        Args: {
          _actor_id: string
          _client_id: string
          _confirmar_expediente?: boolean
          _confirmar_google?: boolean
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
      book_appointment_customer: {
        Args: {
          _atendido_nome?: string
          _client_id: string
          _declaracao_versao?: string
          _ends_at: string
          _idempotency_key?: string
          _notes?: string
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
      book_appointment_guest: {
        Args: {
          _atendido_nome?: string
          _declaracao_versao?: string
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
      book_appointment_guest_com_reserva: {
        Args: {
          _atendido_nome?: string
          _auth_user_id?: string
          _declaracao_versao?: string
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
      book_appointment_whatsapp: {
        Args: {
          _atendido_nome?: string
          _conversation_id: string
          _correlation_id?: string
          _declaracao_versao?: string
          _ends_at: string
          _guest_email?: string
          _guest_name: string
          _guest_phone: string
          _idempotency_key?: string
          _notes?: string
          _professional_id: string
          _request_id?: string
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
      brizu_abrir_caixa: {
        Args: {
          _abertura_cents: number
          _observacao?: string
          _shop_id: string
        }
        Returns: Json
      }
      brizu_abrir_comanda_do_atendimento: {
        Args: { _appointment_id: string; _shop_id: string }
        Returns: {
          comanda_id: string
          ok: boolean
          reason: string
          situacao: string
        }[]
      }
      brizu_abrir_conclusao_do_resgate: {
        Args: { _link_hash: string }
        Returns: Json
      }
      brizu_abrir_convite_pre_cadastro: {
        Args: { _invite_id: string }
        Returns: Json
      }
      brizu_abrir_pedido_de_resgate: {
        Args: {
          _caixa_provada?: boolean
          _codigo_hash: string
          _contato: string
          _email_novo: string
          _estabelecimento: string
          _id: string
          _informado: string
        }
        Returns: boolean
      }
      brizu_abrir_retorno: {
        Args: { _codigo: string; _slug: string }
        Returns: string | null
      }
      brizu_aceitar_convite_de_equipe: {
        Args: { _token_hash: string; _user_id: string }
        Returns: Json
      }
      brizu_aceitar_convite_google: {
        Args: { p_nonce: string; p_professional: string; p_token_hash: string }
        Returns: string
      }
      brizu_aceitar_termos: {
        Args: { _shop_id?: string; _tela: string; _versao: number }
        Returns: undefined
      }
      brizu_acessos_sem_o_suporte: {
        Args: Record<PropertyKey, never>
        Returns: {
          ultimo_acesso: string | null
          user_id: string
        }[]
      }
      brizu_adiantamentos_da_equipe: {
        Args: { _shop_id: string }
        Returns: Json
      }
      brizu_adiantamentos_no_caixa: {
        Args: { _session_id: string }
        Returns: Json
      }
      brizu_agendamentos_com_comprovante: {
        Args: { _ids: string[] }
        Returns: string[]
      }
      brizu_agendar_apagar_fora: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_avisos_de_exclusao: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_blog: { Args: Record<PropertyKey, never>; Returns: boolean }
      brizu_agendar_bloqueios_semanais: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_com_pacote: {
        Args: {
          _client_id: string
          _client_package_id: string
          _confirmar_expediente?: boolean
          _confirmar_google?: boolean
          _confirmar_intervalo?: boolean
          _ends_at: string
          _professional_id: string
          _service_id: string
          _shop_id: string
          _starts_at: string
        }
        Returns: Json
      }
      brizu_agendar_conferencia_faltas: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_dominios: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_encerramento_de_cobrancas: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_encerramento_google: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_expiracao_pedidos_de_midia: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_faxina_fotos: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_fila_da_sofia: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_lembretes: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_lgpd_arquivos: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_limpeza_baldes_vencidos: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_limpeza_fotos_perfil: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_limpeza_plataforma: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_limpeza_sofia: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_notas_fiscais: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_pedidos_de_avaliacao: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_reavaliacao_prontidao: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_reconciliar_evolution: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_renovacao_google: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_retencao_indicacoes: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_retencao_remocoes: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_rotina_cobranca: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_rotinas_da_sofia: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_agendar_varredura_cobranca_cliente: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_ajustar_retorno: {
        Args: { _appointment_id: string; _data: string | null }
        Returns: Json
      }
      brizu_anotar_aviso_do_atraso: {
        Args: { _aviso: string; _horarios: Json }
        Returns: undefined
      }
      brizu_anotar_avisos: {
        Args: { _evento: string; _situacoes: Json }
        Returns: undefined
      }
      brizu_anotar_contestacao: {
        Args: {
          _provas_enviadas: boolean
          _stripe_dispute_id: string
          _tarifa_cents: number
        }
        Returns: undefined
      }
      brizu_anunciar_horario: { Args: { _evento: string }; Returns: string }
      brizu_apagar_conversas_vencidas: {
        Args: { _limite?: number }
        Returns: Json
      }
      brizu_apagar_deste_aparelho: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      brizu_apagar_fora_em_uso: {
        Args: { _id: string; _reserva: string }
        Returns: boolean
      }
      brizu_apagar_mensagem_para_todos: {
        Args: { _external_id: string; _shop_id: string }
        Returns: number
      }
      brizu_aparelho_novo_na_conta: {
        Args: { _segredo: string; _user_id: string }
        Returns: boolean
      }
      brizu_aplicar_bloqueio_google: {
        Args: {
          _ends_at: string
          _existente: boolean
          _id: string
          _professional_id: string
          _reason: string
          _shop_id: string
          _starts_at: string
          _title: string
          _trava: string
        }
        Returns: string
      }
      brizu_aplicar_estorno: {
        Args: {
          _amount_cents: number
          _failure_reason: string | null
          _payment_intent: string | null
          _refund_id: string
          _stripe_refund_id: string | null
          _stripe_status: string
        }
        Returns: string
      }
      brizu_aplicar_retencao_indicacoes: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_aplicar_retencao_remocoes: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_aprovar_resgate: {
        Args: {
          _conferido: string[]
          _conta: string
          _id: string
          _motivo: string
          _sei_que_ninguem_foi_avisado?: boolean
        }
        Returns: string
      }
      brizu_assistente_equipe: {
        Args: {
          _eu_atendo: boolean
          _nome_dono: string
          _outros: string[]
          _shop_id: string
        }
        Returns: Json
      }
      brizu_assistente_publicar: { Args: { _shop_id: string }; Returns: Json }
      brizu_assistente_servicos: {
        Args: { _servicos: Json; _shop_id: string }
        Returns: number
      }
      brizu_atender_agora: {
        Args: {
          _client_id?: string
          _nome?: string
          _professional_id: string
          _service_id: string
        }
        Returns: Json
      }
      brizu_atendimentos_com_falta_desfeita: {
        Args: { _appointment_ids: string[] }
        Returns: string[]
      }
      brizu_atendimentos_no_bloqueio_semanal: {
        Args: {
          _dia_da_semana: number
          _fim?: string
          _inicio?: string
          _professional_id?: string
          _shop_id: string
          _vale_ate?: string
          _vale_de: string
        }
        Returns: Json
      }
      brizu_ativar_profissional: {
        Args: { _ativo: boolean; _professional_id: string; _shop_id: string }
        Returns: undefined
      }
      brizu_atualizar_grupos_do_cliente: {
        Args: {
          p_client_id: string
          p_incluir: string[]
          p_remover: string[]
          p_shop_id: string
        }
        Returns: string[]
      }
      brizu_ausencia_para_avisar: {
        Args: { _ausencia_id: string }
        Returns: Json
      }
      brizu_ausencias_do_estabelecimento: {
        Args: { _shop_id: string }
        Returns: Json
      }
      brizu_auth_sms_concluir: {
        Args: { _entrega: string; _resultado: string }
        Returns: undefined
      }
      brizu_auth_sms_reservar: { Args: { _entrega: string }; Returns: string }
      brizu_avisar_atraso: {
        Args: { _minutos: number; _professional_id: string; _visto: Json }
        Returns: Json
      }
      brizu_avisar_prazo_dos_termos: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      brizu_aviso_ao_cliente_da_ausencia: {
        Args: { _ausencia_id: string; _ids: string[] }
        Returns: Json
      }
      brizu_aviso_da_hora_nova: {
        Args: { _appointment_id: string; _para: string }
        Returns: Json
      }
      brizu_aviso_da_reserva_liberado: {
        Args: { _appointment_id: string; _tipo: string }
        Returns: boolean
      }
      brizu_aviso_de_excesso: {
        Args: { _shop_id: string }
        Returns: {
          ativos: number
          limite: number
          prazo: string
          vencido: boolean
        }[]
      }
      brizu_aviso_de_saida_enviado: {
        Args: {
          _momento: string
          _pedido_id: string
          _shop_id: string
          _user_id: string
        }
        Returns: undefined
      }
      brizu_aviso_do_atendimento: {
        Args: { _appointment_id: string }
        Returns: Json
      }
      brizu_aviso_do_atraso: { Args: { _horarios: Json }; Returns: Json }
      brizu_aviso_do_perfil: { Args: { _shop_id: string }; Returns: Json }
      brizu_avisos_a_enviar: { Args: { _limite: number }; Returns: Json }
      brizu_avisos_de_exclusao_a_enviar: {
        Args: { _limite: number }
        Returns: Json
      }
      brizu_avisos_de_exclusao_falhos: {
        Args: Record<PropertyKey, never>
        Returns: {
          pedido_id: string
          tipo: string
        }[]
      }
      brizu_avisos_do_sino: {
        Args: { _shop_id: string }
        Returns: {
          criado_em: string
          tipo: string
        }[]
      }
      brizu_barrar_sessao_revogada: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      brizu_bloquear_ficha: {
        Args: { _client: string; _motivo: string | null }
        Returns: Json
      }
      brizu_bloquear_minha_agenda: {
        Args: {
          _detalhe?: string
          _ends_at: string
          _professional_id: string
          _starts_at: string
          _titulo: string
        }
        Returns: Json
      }
      brizu_bloqueio_da_ficha: { Args: { _client: string }; Returns: Json }
      brizu_bloqueios_da_equipe_a_ver: {
        Args: { _shop_id: string }
        Returns: number
      }
      brizu_bloqueios_para_o_suporte: {
        Args: { _shop_id: string }
        Returns: {
          dia_da_semana: number | null
          ends_at: string
          feriado: string | null
          fim: string | null
          id: string
          inicio: string | null
          professional_id: string | null
          profissional: string | null
          serie_id: string | null
          starts_at: string
          vale_ate: string | null
        }[]
      }
      brizu_buscar_conta_guardada: {
        Args: { _estabelecimento: string; _nome: string; _telefone: string }
        Returns: Json
      }
      brizu_cadastrar_chave: {
        Args: {
          _chave_publica: string
          _contador: number
          _credencial: string
          _nome: string | null
          _sessao: string
          _transportes: string[] | null
          _user_id: string
        }
        Returns: string
      }
      brizu_cadastro_da_stripe_nao_gravado: {
        Args: { _client_id: string; _customer: string; _shop_id: string }
        Returns: undefined
      }
      brizu_campanha_devolver_a_fila: {
        Args: {
          _motivo: string
          _outbox_event_id: string
          _recipient_id: string
        }
        Returns: string
      }
      brizu_campanha_publico: {
        Args: { _shop_id: string }
        Returns: {
          pulados_recentes: number
          vao_receber: number
        }[]
      }
      brizu_cancelamento_avisado: {
        Args: { _shop_id: string }
        Returns: undefined
      }
      brizu_cancelamento_pedir: {
        Args: {
          _explicacao: string | null
          _nota_id: string
          _quem: string
          _razao: string | null
          _shop_id: string
        }
        Returns: string
      }
      brizu_cancelamento_resultado: {
        Args: {
          _detalhe: string | null
          _espera_segundos: number
          _id: string
          _motivo: string | null
          _reserva: string
          _resposta: string
        }
        Returns: boolean
      }
      brizu_cancelamentos_dos_pacotes: {
        Args: { _shop_id: string }
        Returns: {
          cancelado_em: string
          cancelado_por: string | null
          client_package_id: string
          motivo: string | null
        }[]
      }
      brizu_cancelamentos_reservar: {
        Args: { _limite: number }
        Returns: {
          ambiente: string
          chave_cifrada: string
          emissor: string
          explicacao: string
          id: string
          id_no_emissor: string
          razao: string
          reserva: string
          shop_id: string
        }[]
      }
      brizu_cancelamentos_sem_definicao: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_cancelar_adiantamento: {
        Args: { _adiantamento_id: string; _motivo: string }
        Returns: Json
      }
      brizu_cancelar_convite_de_equipe: {
        Args: { _ator: string; _convite_id: string; _shop_id: string }
        Returns: boolean
      }
      brizu_cancelar_desconexao_google: {
        Args: { p_professional: string; p_refresh_enc: string }
        Returns: undefined
      }
      brizu_cancelar_do_numero: {
        Args: {
          _avisar: boolean
          _client: string
          _horarios: string[]
          _motivo_do_bloqueio?: string
        }
        Returns: Json
      }
      brizu_cancelar_e_devolver: {
        Args: {
          _appointment_id: string
          _payment_id: string
          _saldo_cents: number
        }
        Returns: Json
      }
      brizu_cancelar_lancamento: {
        Args: { _lancamento_id: string; _motivo: string }
        Returns: Json
      }
      brizu_cancelar_pacote: {
        Args: { _client_package_id: string; _motivo: string }
        Returns: Json
      }
      brizu_cancelar_pelo_checkin: { Args: { _token: string }; Returns: string }
      brizu_cancelar_resgate_da_conta: {
        Args: { _id: string }
        Returns: boolean
      }
      brizu_cancelar_resgate_pelo_aviso: {
        Args: { _id: string; _quem: string }
        Returns: boolean
      }
      brizu_cancelar_saida_do_segundo_fator: {
        Args: { _provou_email: boolean; _user_id: string }
        Returns: string
      }
      brizu_casos_do_teste_gratis: {
        Args: Record<PropertyKey, never>
        Returns: {
          criado_em: string
          id: string
          motivo: string
          name: string
          trial_ends_at: string | null
        }[]
      }
      brizu_catalogo_atende_no_dia: {
        Args: { _data: string; _servico?: string; _shop_id: string }
        Returns: boolean
      }
      brizu_chave_pede_fator: {
        Args: { _sessao: string; _user_id: string }
        Returns: boolean
      }
      brizu_checkin_atendimento: {
        Args: { _appointment_id: string }
        Returns: Json
      }
      brizu_checkin_por_token: { Args: { _token: string }; Returns: Json }
      brizu_cidades_do_catalogo: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_clientes_com_clube: {
        Args: { _client_ids: string[]; _shop_id: string }
        Returns: string[]
      }
      brizu_clientes_que_sumiram: {
        Args: {
          _apos_id?: string
          _apos_ultima?: string
          _limite?: number
          _shop_id: string
        }
        Returns: {
          ciclo_dias: number
          ciclo_proprio: boolean
          client_id: string
          conversa_id: string | null
          dias_desde_primeira: number
          dias_desde_ultima: number
          nome: string
          telefone: string
          ultima_visita: string
          ultimo_profissional: string | null
          ultimo_servico: string | null
          visitas: number
        }[]
      }
      brizu_clubes_do_estabelecimento: {
        Args: { _shop_id: string }
        Returns: Json
      }
      brizu_cobranca_pendencias: {
        Args: { p_limite: number }
        Returns: {
          agendamento_id: string | null
          pagamento_id: string | null
          tipo: string
        }[]
      }
      brizu_cobranca_segue_a_encerrar: {
        Args: { _id: string; _reserva: string }
        Returns: boolean
      }
      brizu_cobrancas_a_encerrar_presas: {
        Args: Record<PropertyKey, never>
        Returns: {
          ambiente: string
          anterior: string
          criada_em: string
          loja: string | null
          referencia: string
          shop_id: string
          tentativas: number
          tipo: string
          ultimo_erro: string | null
        }[]
      }
      brizu_codigo_deste_aparelho: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_codigo_do_checkin: {
        Args: { _appointment_id: string }
        Returns: string | null
      }
      brizu_codigos_de_recuperacao_restantes: {
        Args: { _user_id: string }
        Returns: number
      }
      brizu_comecar_conta_nova: {
        Args: { _provado?: string; _sessao: string; _user_id: string }
        Returns: Json
      }
      brizu_comecar_conta_vazia: { Args: { _pedido: string }; Returns: Json }
      brizu_comissao_dos_profissionais: {
        Args: { _shop_id: string }
        Returns: {
          commission_pct: number
          professional_id: string
        }[]
      }
      brizu_comissoes_lista: {
        Args: {
          _antes_de?: string
          _antes_id?: string
          _limite?: number
          _professional_id?: string
          _shop_id: string
          _situacao?: string
        }
        Returns: Json
      }
      brizu_comissoes_minhas: {
        Args: { _dias?: number; _shop_id: string }
        Returns: Json
      }
      brizu_comissoes_pagar_todas: {
        Args: {
          _ate: string
          _professional_id: string
          _quantidade: number
          _shop_id: string
          _total_centavos: number
        }
        Returns: Json
      }
      brizu_comissoes_pagas: { Args: { _shop_id: string }; Returns: Json }
      brizu_comissoes_resumo: { Args: { _shop_id: string }; Returns: Json }
      brizu_comprovante_do_convidado: {
        Args: { _appointment_id: string; _client_id: string; _shop_id: string }
        Returns: Json
      }
      brizu_comprovante_do_sinal: {
        Args: { _appointment_id: string }
        Returns: Json
      }
      brizu_comprovante_pela_equipe: {
        Args: { _appointment_id: string }
        Returns: Json
      }
      brizu_comprovantes_a_enviar: { Args: { _limite: number }; Returns: Json }
      brizu_comunicado_alcance: {
        Args: { _alvo: string | null; _publico: string }
        Returns: Json
      }
      brizu_comunicado_apagar_rascunho: {
        Args: { _id: string }
        Returns: undefined
      }
      brizu_comunicado_encerrar: { Args: { _id: string }; Returns: undefined }
      brizu_comunicado_guardar: {
        Args: {
          _alvo: string | null
          _aparece_em: string | null
          _comeca_em: string
          _id: string | null
          _mostrar_ao_cliente: boolean
          _por_email: boolean
          _publico: string
          _termina_em: string | null
          _texto: string
          _tipo: string
          _titulo: string
        }
        Returns: string
      }
      brizu_comunicado_li: {
        Args: { _id: string; _shop_id: string }
        Returns: undefined
      }
      brizu_comunicado_mudar_fim: {
        Args: { _id: string; _termina_em: string }
        Returns: undefined
      }
      brizu_comunicado_publicar: {
        Args: { _id: string; _sem_oferta?: boolean }
        Returns: undefined
      }
      brizu_comunicado_quem_leu: {
        Args: { _id: string }
        Returns: {
          email: string
          estabelecimentos: string[]
          lido_em: string
        }[]
      }
      brizu_comunicados_a_enviar: { Args: { _limite: number }; Returns: Json }
      brizu_comunicados_ao_cliente: {
        Args: { _shop_id?: string }
        Returns: Json
      }
      brizu_comunicados_da_plataforma: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_comunicados_do_painel: { Args: { _shop_id: string }; Returns: Json }
      brizu_conciliacao_da_loja: {
        Args: { _loja: string }
        Returns: {
          criado_em: string
          fichas: Json
          grupo: string
          motivo: string
        }[]
      }
      brizu_concluir_apagar_fora: {
        Args: {
          _id: string
          _motivo?: string
          _reserva: string
          _resultado: string
        }
        Returns: boolean
      }
      brizu_concluir_cobranca_a_encerrar: {
        Args: {
          _assinatura?: string
          _dispensar?: boolean
          _erro?: string
          _id: string
          _reserva: string
        }
        Returns: boolean
      }
      brizu_concluir_encerramento_google: {
        Args: {
          _erro?: string
          _id: string
          _reserva: string
          _resultado: string
        }
        Returns: boolean
      }
      brizu_concluir_envio_do_convite: {
        Args: { _convite_id: string; _enviado: boolean }
        Returns: boolean
      }
      brizu_concluir_saida_do_segundo_fator: {
        Args: { _sessao: string; _user_id: string }
        Returns: boolean
      }
      brizu_conexao_da_prova: { Args: { _shop_id: string }; Returns: string | null }
      brizu_conferir_codigo_do_segundo_fator: {
        Args: {
          _codigo_hash: string
          _ligar: boolean
          _sessao: string
          _user_id: string
        }
        Returns: boolean
      }
      brizu_conferir_contestacoes_perdidas: {
        Args: { _assinaturas: Json; _perdidas: Json; _revertidas: string[] }
        Returns: {
          assinatura: string
          dado: string
          estabelecimento: string
        }[]
      }
      brizu_conferir_email_da_conta: {
        Args: { _codigo_hash: string; _user_id: string }
        Returns: string | null
      }
      brizu_conferir_importacao_de_clientes: {
        Args: { _linhas: Json; _shop_id: string }
        Returns: Json
      }
      brizu_conferir_o_caixa: {
        Args: { _contado_cents: number; _session_id: string }
        Returns: Json
      }
      brizu_conferir_venda_sem_estoque: {
        Args: { _id: number }
        Returns: undefined
      }
      brizu_confirmacao_do_numero: { Args: { _shop_id: string }; Returns: Json }
      brizu_confirmacao_recente: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_confirmar_agendamento_pago: {
        Args: { p_appointment_id: string }
        Returns: string
      }
      brizu_confirmar_entrada: {
        Args: { _codigo_hash: string; _pedido: string }
        Returns: Json
      }
      brizu_confirmar_fuso_da_loja: {
        Args: { _fuso: string; _shop_id: string }
        Returns: string
      }
      brizu_confirmar_numero_da_ficha: {
        Args: { _client: string }
        Returns: Json
      }
      brizu_confirmar_pedido_de_resgate: {
        Args: { _codigo_hash: string; _id: string }
        Returns: boolean
      }
      brizu_confirmar_pelo_codigo: {
        Args: { _client: string; _codigo: string; _passar?: boolean }
        Returns: string
      }
      brizu_confirmar_preco_do_atendimento: {
        Args: { _appointment_id: string; _preco: number }
        Returns: Json
      }
      brizu_confirmar_presenca: {
        Args: { _shop_id: string; _telefone: string }
        Returns: Json
      }
      brizu_confirmar_presenca_do_cliente: {
        Args: { _appointment_id: string }
        Returns: string
      }
      brizu_confirmar_resgate: { Args: { _id: string }; Returns: string }
      brizu_confirmar_telefone_whatsapp: {
        Args: { _fone: string; _user_id: string }
        Returns: string
      }
      brizu_confirmar_titular_da_ficha: {
        Args: { _client: string }
        Returns: Json
      }
      brizu_conta_do_whatsapp: { Args: { _fone: string }; Returns: string }
      brizu_conta_ficou_sem_porta: {
        Args: { _user_id: string }
        Returns: boolean
      }
      brizu_conta_por_email: { Args: { _email: string }; Returns: string }
      brizu_contar_caixa: {
        Args: { _contado_cents: number; _session_id: string }
        Returns: Json
      }
      brizu_contar_passo: {
        Args: { _passo: string; _shop_id: string }
        Returns: undefined
      }
      brizu_contar_passo_do_site: {
        Args: { _origem: string; _passo: string }
        Returns: undefined
      }
      brizu_contato_das_minhas_lojas: {
        Args: Record<PropertyKey, never>
        Returns: {
          address: string | null
          city: string | null
          latitude: number | null
          longitude: number | null
          neighborhood: string | null
          phone: string | null
          shop_id: string
          state: string | null
          whatsapp: string | null
        }[]
      }
      brizu_contatos_do_encerramento_google: {
        Args: { _feitos?: string[]; _id: string; _reserva: string }
        Returns: string[]
      }
      brizu_contestacoes_a_conferir: {
        Args: { _limite: number }
        Returns: string[]
      }
      brizu_contestacoes_da_loja: {
        Args: { _shop_id: string }
        Returns: {
          atendimento_id: string | null
          cliente: string | null
          contestacao_id: string
          inicio: string | null
          liquido_cents: number | null
          pede_provas: boolean
          provas_ate: string | null
          repasse: string
          sai_do_repasse: boolean
          situacao: string
          taxa_cents: number | null
          valor_cents: number
        }[]
      }
      brizu_corrigir_comissao: {
        Args: { _centavos: number; _commission_id: string; _resposta: string }
        Returns: Json
      }
      brizu_corrigir_formas: {
        Args: { _comanda_id: string; _formas: Json }
        Returns: Json
      }
      brizu_corrigir_formas_do_pacote: {
        Args: { _client_package_id: string; _formas: Json }
        Returns: Json
      }
      brizu_corrigir_lancamento: {
        Args: {
          _categoria: string
          _descricao: string
          _dia: string
          _forma: string
          _lancamento_id: string
          _motivo: string
          _valor_cents: number
        }
        Returns: Json
      }
      brizu_criar_bloqueio: {
        Args: {
          _detalhe?: string
          _ends_at: string
          _professional_id?: string
          _shop_id: string
          _starts_at: string
          _titulo: string
        }
        Returns: Json
      }
      brizu_criar_bloqueio_semanal: {
        Args: {
          _detalhe?: string
          _dia_da_semana: number
          _fim?: string
          _inicio?: string
          _professional_id?: string
          _shop_id: string
          _titulo: string
          _vale_ate?: string
          _vale_de: string
        }
        Returns: Json
      }
      brizu_criar_empresa: {
        Args: {
          _name: string
          _phone?: string
          _ramos: string[]
          _slug: string
        }
        Returns: string
      }
      brizu_criar_link_do_horario: {
        Args: { _appointment_id: string; _hash: string }
        Returns: boolean
      }
      brizu_criar_override: {
        Args: {
          _action: string
          _amount_cents: number
          _expires_at: string
          _granted_by: string
          _new_plan: string
          _reason: string
          _shop_id: string
          _source: string
        }
        Returns: Json
      }
      brizu_criar_recorrencia: {
        Args: {
          _confirmar_expediente_em?: string[]
          _confirmar_google_em?: string[]
          _count: number
          _freq: string
          _parent_id: string
        }
        Returns: Json
      }
      brizu_cupom_da_comanda: { Args: { _comanda_id: string }; Returns: Json }
      brizu_dar_adiantamento: {
        Args: {
          _chave: string
          _forma: string
          _profissional_id: string
          _shop_id: string
          _valor_cents: number
        }
        Returns: Json
      }
      brizu_decidir_folga: {
        Args: { _aprovar: boolean; _ausencia_id: string }
        Returns: Json
      }
      brizu_definir_canal_de_aviso: {
        Args: { _canal: string; _modo: string }
        Returns: Json
      }
      brizu_definir_chaves_do_profissional: {
        Args: {
          _atende_sem_hora?: boolean
          _atraso?: boolean
          _folga?: boolean
          _pausa?: boolean
          _shop_id: string
        }
        Returns: Json
      }
      brizu_definir_comissao_em_pacote: {
        Args: { _ligada: boolean; _shop_id: string }
        Returns: boolean
      }
      brizu_definir_dias_fechados: {
        Args: { _fechado: boolean; _itens: Json; _shop_id: string }
        Returns: number
      }
      brizu_definir_feriados_fechados: {
        Args: { _fechado: boolean; _itens: Json; _shop_id: string }
        Returns: number
      }
      brizu_definir_inicio_pelo_profissional: {
        Args: { _shop_id: string; _valor: boolean }
        Returns: boolean
      }
      brizu_definir_meta: {
        Args: {
          _atendimentos?: number
          _mes: string
          _professional_id: string
          _shop_id: string
          _valor_centavos?: number
        }
        Returns: undefined
      }
      brizu_definir_meu_consentimento: {
        Args: { _aceito: boolean; _shop_id: string; _versao?: string }
        Returns: undefined
      }
      brizu_definir_recepcao_vende_pacote: {
        Args: { _ligada: boolean; _shop_id: string }
        Returns: boolean
      }
      brizu_denuncia_agir: {
        Args: { _ato: string; _denuncia_id: string; _texto: string | null }
        Returns: Json
      }
      brizu_denunciar_perfil: {
        Args: {
          _chave: string
          _contato: string | null
          _motivo: string
          _slug: string
          _texto: string | null
        }
        Returns: Json
      }
      brizu_denuncias_do_perfil: {
        Args: {
          _depois_em: string | null
          _depois_id: string | null
          _encerradas: boolean
          _profile_id: string
        }
        Returns: Json
      }
      brizu_denuncias_listar: {
        Args: {
          _depois_em?: string | null
          _depois_perfil?: string | null
          _encerradas?: boolean
        }
        Returns: Json
      }
      brizu_desbloquear_minha_agenda: {
        Args: { _bloqueio_id: string }
        Returns: Json
      }
      brizu_desconectar_google: {
        Args: { p_email: string; p_professional: string; p_refresh_enc: string }
        Returns: string
      }
      brizu_dispensar_comece_por_aqui: {
        Args: { _shop_id: string }
        Returns: undefined
      }
      brizu_desfazer_ausencia: { Args: { _ausencia_id: string }; Returns: Json }
      brizu_desfazer_chegada: {
        Args: { _appointment_id: string; _motivo: string }
        Returns: Json
      }
      brizu_desfazer_conclusao: {
        Args: { _appointment_id: string; _motivo: string }
        Returns: Json
      }
      brizu_desfazer_confirmacao_do_titular: {
        Args: { _client: string }
        Returns: Json
      }
      brizu_desfazer_devolucao: {
        Args: { _devolucao_id: string }
        Returns: Json
      }
      brizu_desfazer_entrega_da_gorjeta: {
        Args: { _gorjeta_id: string }
        Returns: Json
      }
      brizu_desfazer_falta: {
        Args: { _appointment_id: string; _motivo: string }
        Returns: Json
      }
      brizu_desfazer_importacao_de_clientes: {
        Args: { _importacao_id: string; _shop_id: string }
        Returns: Json
      }
      brizu_desistir_do_resgate_sem_envio: {
        Args: { _id: string }
        Returns: undefined
      }
      brizu_desligar_codigo_por_email: {
        Args: { _sessao: string; _user_id: string }
        Returns: boolean
      }
      brizu_desligar_google_sem_acesso: {
        Args: { _professional_id: string; _shop_id: string }
        Returns: undefined
      }
      brizu_desligar_segundo_fator_perdido: {
        Args: { _sessao: string; _user_id: string }
        Returns: boolean
      }
      brizu_despesa_do_caixa: {
        Args: {
          _chave: string
          _descricao: string
          _session_id: string
          _valor_cents: number
        }
        Returns: Json
      }
      brizu_destaque_ativar_compra: {
        Args: {
          _dias: number
          _ramo: string
          _referencia: string
          _shop_id: string
        }
        Returns: string
      }
      brizu_destaque_buscar: { Args: { _slug: string }; Returns: Json }
      brizu_destaque_conceder: {
        Args: { _dias: number; _ramo: string; _shop_id: string }
        Returns: string
      }
      brizu_destaque_configurar: {
        Args: {
          _max_participantes: number
          _preco_15: number | null
          _preco_30: number | null
          _preco_7: number | null
          _vagas: number
          _venda_ligada: boolean
        }
        Returns: undefined
      }
      brizu_destaque_da_loja: { Args: { _shop_id: string }; Returns: Json }
      brizu_destaque_encerrar: {
        Args: { _destaque_id: string; _motivo: string }
        Returns: undefined
      }
      brizu_destaque_painel: { Args: Record<PropertyKey, never>; Returns: Json }
      brizu_destaques_no_ar: {
        Args: Record<PropertyKey, never>
        Returns: {
          posicao: number
          shop_id: string
        }[]
      }
      brizu_destino_da_chave_google: {
        Args: { _id: string; _reserva: string }
        Returns: string
      }
      brizu_devolucoes_da_comanda: {
        Args: { _comanda_id: string }
        Returns: Json
      }
      brizu_devolucoes_do_pacote: {
        Args: { _client_package_id: string }
        Returns: Json
      }
      brizu_devolucoes_que_falharam: {
        Args: { _shop_id: string }
        Returns: {
          atendimento_id: string | null
          cliente: string | null
          contestacao: string | null
          estorno_id: string
          fora_do_livro_cents: number
          inicio: string | null
          pagamento_id: string
          pode_devolver: boolean
          precisa_voltar: boolean
          situacao: string | null
          valor_cents: number
        }[]
      }
      brizu_devolver_ao_ar: {
        Args: { _medida: string; _shop_id: string }
        Returns: undefined
      }
      brizu_devolver_conta_pela_plataforma: {
        Args: { _conferido: string[]; _conta: string; _motivo: string }
        Returns: number
      }
      brizu_devolver_do_pacote: {
        Args: {
          _chave: string
          _ciente?: boolean
          _client_package_id: string
          _forma: string
          _motivo: string
          _valor_cents: number
        }
        Returns: Json
      }
      brizu_devolver_gorjeta: {
        Args: { _forma: string; _gorjeta_id: string }
        Returns: Json
      }
      brizu_devolver_no_balcao: {
        Args: {
          _chave: string
          _ciente?: boolean
          _comanda_id: string
          _forma: string
          _motivo: string
          _valor_cents: number
        }
        Returns: Json
      }
      brizu_devolver_tentativa: {
        Args: { _chaves: string[] }
        Returns: undefined
      }
      brizu_dias_especiais: {
        Args: { _ate: string; _de: string; _shop_id: string }
        Returns: Json
      }
      brizu_dias_especiais_publicos: {
        Args: { _shop_id: string }
        Returns: Json
      }
      brizu_dizer_quem_fez: {
        Args: { _item_id: string; _professional_id: string }
        Returns: Json
      }
      brizu_dominio_cadastrar: {
        Args: { _dominio: string; _shop_id: string }
        Returns: Json
      }
      brizu_dominio_reconferido: {
        Args: { _codigo: string; _id: string; _resultado: string }
        Returns: undefined
      }
      brizu_dominio_remover: {
        Args: { _id: string; _shop_id: string }
        Returns: boolean
      }
      brizu_dominio_resolver: { Args: { _dominio: string }; Returns: string | null }
      brizu_dominio_verificado: {
        Args: { _ator: string; _codigo: string; _id: string }
        Returns: boolean
      }
      brizu_dominios_a_reconferir: {
        Args: { _limite: number }
        Returns: {
          codigo: string
          dominio: string
          id: string
        }[]
      }
      brizu_dominios_conhecidos: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      brizu_dominios_da_loja: { Args: { _shop_id: string }; Returns: Json }
      brizu_dona_da_loja: {
        Args: { _shop_id: string; _user_id: string }
        Returns: boolean
      }
      brizu_emissor_aviso_gravar: {
        Args: {
          _quem: string
          _referencia: string
          _segredo_cifrado: string
          _shop_id: string
          _versao: string
        }
        Returns: boolean
      }
      brizu_emissor_aviso_segredo: {
        Args: { _referencia: string }
        Returns: {
          ambiente: string
          emissor: string
          segredo_cifrado: string
          shop_id: string
        }[]
      }
      brizu_emissor_gravar: {
        Args: {
          _chave_cifrada: string
          _emissor: string
          _final: string
          _quem: string
          _shop_id: string
          _versao: string | null
        }
        Returns: string
      }
      brizu_emissor_para_testar: {
        Args: { _quem: string; _shop_id: string }
        Returns: {
          ambiente: string
          chave_cifrada: string
          cnpj: string | null
          emissor: string
          versao: string
        }[]
      }
      brizu_emissor_remover: {
        Args: { _quem: string; _shop_id: string; _versao: string }
        Returns: string
      }
      brizu_emissor_testado: {
        Args: {
          _cnpj: string | null
          _codigo: string | null
          _conta?: string | null
          _motivo: string | null
          _quem: string
          _shop_id: string
          _versao: string
        }
        Returns: boolean
      }
      brizu_emissor_ver: {
        Args: { _quem: string; _shop_id: string }
        Returns: Json
      }
      brizu_emitente_da_comanda: {
        Args: { _comanda_id: string }
        Returns: Json
      }
      brizu_emitir_convite_de_equipe: {
        Args: {
          _ator: string
          _email: string
          _expira_em: string
          _papel: Database["public"]["Enums"]["member_role"]
          _professional_id: string
          _shop_id: string
          _token_hash: string
        }
        Returns: Json
      }
      brizu_emitir_convite_de_posse: {
        Args: {
          _ator: string
          _enviado_para?: string
          _expira_em: string
          _shop_id: string
          _token_hash: string
        }
        Returns: undefined
      }
      brizu_emitir_convite_pre_cadastro: {
        Args: {
          _emitido_por: string
          _expires_at: string
          _forcar: boolean
          _motivo: string
          _pre_registration_id: string
          _status_esperado: string
          _token_hash: string
          _versao_esperada: number
        }
        Returns: Json
      }
      brizu_encerrar_adiantamento: {
        Args: {
          _forma?: string
          _motivo: string
          _profissional_id: string
          _saldo_cents: number
          _shop_id: string
          _tipo: string
          _valor_cents: number
        }
        Returns: Json
      }
      brizu_encerrar_bloqueio_semanal: {
        Args: { _serie_id: string }
        Returns: Json
      }
      brizu_encerrar_clube: {
        Args: {
          _agora: boolean
          _devolver_cents: number
          _forma: string
          _motivo: string
          _pedido_id: string
          _subscription_id: string
        }
        Returns: Json
      }
      brizu_encerrar_resgate: {
        Args: { _id: string; _motivo: string }
        Returns: string
      }
      brizu_encerrar_sessoes: { Args: { _user_id: string }; Returns: boolean }
      brizu_enfileirar_contatos_da_loja: {
        Args: { p_limite?: number; p_professional: string }
        Returns: number
      }
      brizu_entrada_whatsapp: {
        Args: {
          _codigo_hash: string
          _fone: string
          _pedido: string
          _segredo: string
        }
        Returns: Json
      }
      brizu_entrar_na_fila: {
        Args: {
          _dia: string
          _professional_id?: string
          _service_id: string
          _shop_id: string
        }
        Returns: Json
      }
      brizu_entregar_gorjetas: {
        Args: { _forma: string; _ids: string[]; _shop_id: string }
        Returns: Json
      }
      brizu_envios_google_em_voo: {
        Args: { p_professional: string }
        Returns: number
      }
      brizu_escopo_do_ator_na_agenda: {
        Args: { _actor_id: string; _professional_id: string; _shop_id: string }
        Returns: string
      }
      brizu_estado_da_sessao: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      brizu_eventos_do_encerramento_google: {
        Args: { _feitos?: string[]; _id: string; _reserva: string }
        Returns: string[]
      }
      brizu_expirar_pedidos_de_midia_whatsapp: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      brizu_exportacoes_de_clientes: {
        Args: { _shop_id: string }
        Returns: {
          filtro: string
          id: string
          quando: string
          quantidade: number
          quem: string | null
        }[]
      }
      brizu_exportacoes_para_o_contador: {
        Args: { _shop_id: string }
        Returns: {
          ate: string
          de: string
          id: string
          quando: string
          quantidade: number
          quem: string | null
        }[]
      }
      brizu_exportar_clientes: {
        Args: { _shop_id: string; _so_ativos: boolean }
        Returns: Json
      }
      brizu_exportar_deste_aparelho: {
        Args: { _sessao: string; _user_id: string }
        Returns: Json
      }
      brizu_exportar_para_o_contador: {
        Args: { _ate: string; _de: string; _shop_id: string }
        Returns: Json
      }
      brizu_falhas_apagar_fora: {
        Args: Record<PropertyKey, never>
        Returns: {
          ambiente: string
          cadastro: string
          estabelecimento: string
          motivo: string
          tipo: string
        }[]
      }
      brizu_falta_parada_ha: {
        Args: { _event_id: string; _segundos: number }
        Returns: boolean
      }
      brizu_fazer_checkin: {
        Args: { _appointment_id: string; _origem: string }
        Returns: Json
      }
      brizu_fechar_resgate: { Args: { _id: string }; Returns: boolean }
      brizu_feriados_nacionais: { Args: { _ano: number }; Returns: string[] }
      brizu_ficar_com_o_valor: {
        Args: { _estorno_id: string }
        Returns: boolean
      }
      brizu_ficha_aberta_no_atendimento: {
        Args: { _client: string }
        Returns: boolean
      }
      brizu_ficha_config_gravar: {
        Args: { _recepcao_le: boolean; _shop_id: string }
        Returns: Json
      }
      brizu_ficha_config_ler: { Args: { _shop_id: string }; Returns: Json }
      brizu_ficha_corrigir_telefone: {
        Args: { _ficha: string; _telefone: string }
        Returns: undefined
      }
      brizu_ficha_gravar: {
        Args: { _client_id: string; _respostas: Json }
        Returns: Json
      }
      brizu_ficha_ler: {
        Args: {
          _client_id: string
          _versao_id?: string
          _versoes_apos_id?: string
        }
        Returns: Json
      }
      brizu_ficha_mostra: {
        Args: { _client: string; _desde: string }
        Returns: boolean
      }
      brizu_ficha_pelo_whatsapp: {
        Args: { _shop_id: string; _telefone: string }
        Returns: {
          client_id: string
          client_name: string
          motivo: string
          nacional: string
        }[]
      }
      brizu_ficha_sinais: { Args: { _client_ids: string[] }; Returns: Json }
      brizu_fichas_a_conferir: {
        Args: { _client_ids: string[] }
        Returns: {
          client_id: string
          desde: string
        }[]
      }
      brizu_fichas_da_conta: {
        Args: { _quem: string }
        Returns: {
          aberta_em: string
          loja: string
          motivo: string
        }[]
      }
      brizu_fichas_sem_nome_na_mensagem: {
        Args: { _client_ids: string[] }
        Returns: string[]
      }
      brizu_fila_disponivel: { Args: { _shop_id: string }; Returns: boolean }
      brizu_fila_quem_reservou: {
        Args: { _shop_id: string }
        Returns: string[]
      }
      brizu_financeiro_do_mes: {
        Args: { _mes?: string; _shop_id: string }
        Returns: Json
      }
      brizu_financeiro_lancamentos: {
        Args: {
          _antes_de?: string
          _antes_do_dia?: string
          _antes_id?: string
          _limite?: number
          _shop_id: string
        }
        Returns: Json
      }
      brizu_financeiro_pagamentos: {
        Args: { _fim: string; _inicio: string; _shop_id: string }
        Returns: Json
      }
      brizu_financeiro_recebimentos_kpis: {
        Args: {
          _ate: string
          _hoje: string
          _mes: string
          _semana: string
          _shop_id: string
        }
        Returns: {
          fechada_sem_data: string | null
          hoje_cents: number
          mes_cents: number
          semana_cents: number
        }[]
      }
      brizu_financeiro_recebimentos_lista: {
        Args: {
          _cursor_aberta: string | null
          _cursor_id: string | null
          _desde: string
          _limite: number
          _shop_id: string
        }
        Returns: {
          cliente: string | null
          closed_at: string | null
          id: string
          opened_at: string
          payment_method: string | null
          status: string
          total_cents: number
        }[]
      }
      brizu_fora_do_ar: {
        Args: { _shop_id: string }
        Returns: {
          motivo_da_ocultacao: string
          motivo_da_suspensao: string
          oculta: boolean
          suspensa: boolean
        }[]
      }
      brizu_fotos_assistente_orfas: {
        Args: { _horas: number; _limite: number }
        Returns: string[]
      }
      brizu_gerar_codigo_de_indicacao: {
        Args: { _shop_id: string }
        Returns: string
      }
      brizu_gerencia_da_loja: {
        Args: { _shop_id: string; _user_id: string }
        Returns: boolean
      }
      brizu_google_sem_acesso: {
        Args: { _shop_id: string }
        Returns: {
          ativo: boolean
          nome: string
          professional_id: string
        }[]
      }
      brizu_gorjetas_da_loja: { Args: { _shop_id: string }; Returns: Json }
      brizu_gorjetas_do_caixa: { Args: { _session_id: string }; Returns: Json }
      brizu_gravar_canal_google: {
        Args: {
          _canal: string
          _canal_anterior: string
          _conexao: string
          _expira: string
          _professional_id: string
          _recurso: string
        }
        Returns: string
      }
      brizu_gravar_codigos_de_recuperacao: {
        Args: { _hashes: string[]; _user_id: string }
        Returns: boolean
      }
      brizu_gravar_conexao_da_prova: {
        Args: { _numero: string | null; _shop_id: string }
        Returns: undefined
      }
      brizu_gravar_conexao_google: {
        Args: {
          p_access_enc: string
          p_email: string
          p_expires_at: string
          p_nonce: string
          p_professional: string
          p_refresh_enc: string
          p_scope: string
        }
        Returns: string
      }
      brizu_gravar_estado_assinatura: {
        Args: {
          _cycle: string
          _esperado_status?: string
          _esperado_vencimento?: string
          _fim_periodo: string
          _inicio_periodo: string
          _origem?: string
          _plan: string
          _rebaixar_so_da_origem?: string
          _shop_id: string
          _status: string
          _versao?: string
        }
        Returns: {
          gravado: boolean
          vencimento: string
        }[]
      }
      brizu_gravar_evento_de_falta: {
        Args: {
          _appointment_id: string
          _charge_amount: number
          _charge_percent: number
          _reason?: string
          _service_value: number
        }
        Returns: Json
      }
      brizu_gravar_evento_google: {
        Args: {
          p_appointment: string
          p_event_id: string
          p_professional: string
          p_refresh_enc: string
          p_shop: string
        }
        Returns: string
      }
      brizu_gravar_link_do_resgate: {
        Args: { _id: string; _link_hash: string }
        Returns: boolean
      }
      brizu_gravar_lista_do_resgate: {
        Args: { _itens: string[] }
        Returns: undefined
      }
      brizu_gravar_observacao_do_cliente: {
        Args: {
          _appointment_id: string
          _chave?: string
          _texto: string
          _user_id?: string
        }
        Returns: boolean
      }
      brizu_gravar_saldo: {
        Args: { _negativo_cents: number; _shop_id: string }
        Returns: undefined
      }
      brizu_guardar_email_do_pagador: {
        Args: { _email: string; _payment_id: string }
        Returns: undefined
      }
      brizu_ha_sessao_pela_equipe: {
        Args: { _appointment_id: string }
        Returns: boolean
      }
      brizu_historico_da_equipe: {
        Args: {
          _antes_de?: string
          _antes_do_id?: string
          _ator: string
          _shop_id: string
        }
        Returns: Json
      }
      brizu_historico_do_atendimento: {
        Args: { _appointment_id: string }
        Returns: {
          criado_em: string
          de: string | null
          de_profissional: string | null
          evento: string
          motivo: string | null
          mudou_horario: boolean
          origem: string
          para: string | null
          para_profissional: string | null
          quem: string | null
          quem_e_cliente: boolean
        }[]
      }
      brizu_horario_mostra: {
        Args: { _appointment_id: string }
        Returns: boolean
      }
      brizu_horario_pelo_link: { Args: { _hash: string }; Returns: Json }
      brizu_horarios_a_conferir: {
        Args: { _appointment_ids: string[] }
        Returns: string[]
      }
      brizu_horarios_da_ausencia: {
        Args: { _ausencia_id: string }
        Returns: Json
      }
      brizu_horarios_da_ficha_a_conferir: {
        Args: { _ficha: string }
        Returns: {
          horario: string
          inicio: string
          libera_em: string | null
          motivo: string | null
          servico: string | null
          situacao: string
        }[]
      }
      brizu_horarios_de_ausentes: {
        Args: { _ids: string[] }
        Returns: string[]
      }
      brizu_horarios_dos_profissionais: {
        Args: { _shop_id: string }
        Returns: Json
      }
      brizu_idempotencia_renovar: {
        Args: { _dono: string; _key: string }
        Returns: string
      }
      brizu_idempotencia_retomar: {
        Args: { _key: string; _novo_dono: string; _prazo_segundos: number }
        Returns: string
      }
      brizu_importacoes_de_clientes: {
        Args: { _shop_id: string }
        Returns: {
          apagadas: number | null
          criadas: number
          desfeita_em: string | null
          id: string
          pode_desfazer: boolean
          quando: string
          quem: string | null
        }[]
      }
      brizu_importar_clientes: {
        Args: {
          _chave: string
          _declaracao: string
          _linhas: Json
          _shop_id: string
        }
        Returns: Json
      }
      brizu_importar_contatos_pendentes: {
        Args: { p_varredura_completa?: boolean }
        Returns: number
      }
      brizu_incluir_no_clube: {
        Args: {
          _client_id: string
          _forma: string
          _pedido_id: string
          _plan_id: string
          _shop_id: string
        }
        Returns: Json
      }
      brizu_indicacoes_do_estabelecimento: {
        Args: { _shop_id: string }
        Returns: Json
      }
      brizu_indicar_salao: {
        Args: {
          _cidade_nome: string
          _cidade_slug: string
          _consentimento: boolean
          _contato: string | null
          _nome_do_salao: string
          _uf: string | null
        }
        Returns: string
      }
      brizu_informar_indicacao: {
        Args: { _codigo: string; _shop_id: string }
        Returns: string
      }
      brizu_iniciar_envio_google: {
        Args: { p_professional: string; p_refresh_enc: string }
        Returns: string
      }
      brizu_iniciar_releitura_google: {
        Args: { _professional_id: string; _segundos: number }
        Returns: string
      }
      brizu_inicio_do_dia_da_loja: {
        Args: { _shop_id: string }
        Returns: string
      }
      brizu_ja_usei_o_teste_gratis: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_lancamentos_mudados: {
        Args: { _antes_de?: string; _antes_id?: string; _shop_id: string }
        Returns: Json
      }
      brizu_lancar: {
        Args: {
          _categoria: string
          _chave: string
          _descricao: string
          _dia: string
          _forma: string
          _pelo_caixa: boolean
          _shop_id: string
          _tipo: string
          _valor_cents: number
        }
        Returns: Json
      }
      brizu_lembretes_da_troca: {
        Args: Record<PropertyKey, never>
        Returns: {
          appointment_id: string
          lembrete_id: string | null
          shop_id: string
          tipo: string
        }[]
      }
      brizu_liberar_credencial: {
        Args: { _tipo: string; _valor?: string }
        Returns: Json
      }
      brizu_liberar_faltas: { Args: { _client: string }; Returns: Json }
      brizu_liberar_meio: {
        Args: { _dono: string; _shop_id: string }
        Returns: undefined
      }
      brizu_liberar_pelo_numero: {
        Args: { _acao: string; _segredo: string; _user_id: string }
        Returns: Json
      }
      brizu_liberar_primeiro_email: {
        Args: { _email: string; _user_id: string }
        Returns: string | null
      }
      brizu_liberar_renovacao_google: {
        Args: {
          _espera_s: number
          _professional_id: string
          _reler_pendente: boolean
          _reserva: string
        }
        Returns: undefined
      }
      brizu_liberar_reserva_vencida: {
        Args: { p_appointment_id: string }
        Returns: string
      }
      brizu_ligar_confirmacao_do_numero: {
        Args: { _ligar: boolean; _shop_id: string }
        Returns: Json
      }
      brizu_ligar_retorno_automatico: {
        Args: { _ligar: boolean; _shop_id: string }
        Returns: Json
      }
      brizu_limpar_baldes_vencidos: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      brizu_limpar_conteudo_dos_envios: {
        Args: { _limite?: number }
        Returns: number
      }
      brizu_link_cancelar: { Args: { _hash: string }; Returns: string }
      brizu_link_confirmar_presenca: {
        Args: { _hash: string }
        Returns: boolean
      }
      brizu_link_de_saida_do_atendimento: {
        Args: { _appointment_id: string }
        Returns: string
      }
      brizu_link_do_resgate_enviado: {
        Args: { _id: string; _link_hash: string }
        Returns: undefined
      }
      brizu_link_para_horarios: { Args: { _hash: string }; Returns: Json }
      brizu_link_remarcar: {
        Args: { _hash: string; _starts_at: string }
        Returns: string
      }
      brizu_lista_de_apagamentos: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_lista_do_resgate: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      brizu_loja_em_resgate: { Args: { _shop_id: string }; Returns: string | null }
      brizu_manter_comissao: {
        Args: { _questionamento_id: number; _resposta: string }
        Returns: Json
      }
      brizu_manter_releitura_google: {
        Args: { _id: string; _professional_id: string; _segundos: number }
        Returns: boolean
      }
      brizu_marcacao_da_ficha: { Args: { _client: string }; Returns: Json }
      brizu_marcados_sob_bloqueios_da_equipe: {
        Args: { _shop_id: string }
        Returns: {
          bloqueio_id: string
          marcados: number
          na_campainha: boolean
        }[]
      }
      brizu_marcar_de_novo: {
        Args: { _client: string; _lote: string }
        Returns: Json
      }
      brizu_marcar_desconectando_google: {
        Args: { p_professional: string; p_refresh_enc: string }
        Returns: boolean
      }
      brizu_marcar_quem_fez: {
        Args: { _item_id: string; _professional_id: string }
        Returns: Json
      }
      brizu_medicao_de_retorno: {
        Args: { _dias?: number; _shop_id: string }
        Returns: Json
      }
      brizu_metas_da_equipe: {
        Args: { _mes: string; _shop_id: string }
        Returns: Json
      }
      brizu_meu_aparelho: { Args: Record<PropertyKey, never>; Returns: Json }
      brizu_meu_recibo: { Args: { _appointment_id: string }; Returns: Json }
      brizu_meus_adiantamentos: { Args: { _shop_id: string }; Returns: Json }
      brizu_meus_canais_de_aviso: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_meus_clubes: { Args: Record<PropertyKey, never>; Returns: Json }
      brizu_meus_consentimentos: {
        Args: Record<PropertyKey, never>
        Returns: {
          aceito: boolean
          atualizado_em: string | null
          impedimento: string | null
          loja: string
          shop_id: string
          texto: string
          versao: string
        }[]
      }
      brizu_meus_marcados_no_periodo: {
        Args: { _ends_at: string; _professional_id: string; _starts_at: string }
        Returns: Json
      }
      brizu_meus_pacotes: {
        Args: Record<PropertyKey, never>
        Returns: {
          cancelado_em: string | null
          comprado_em: string
          descricao: string | null
          devolvido_cents: number
          id: string
          loja: string
          loja_fuso: string
          loja_slug: string
          pacote: string
          servicos: string[]
          sessoes_usadas: number
          status: string
          total_sessoes: number
          vence_em: string | null
        }[]
      }
      brizu_meus_recibos: { Args: { _ids: string[] }; Returns: string[] }
      brizu_meus_termos: { Args: Record<PropertyKey, never>; Returns: Json }
      brizu_minha_meta: { Args: { _shop_id: string }; Returns: Json }
      brizu_minha_sessao: { Args: { _appointment_id: string }; Returns: Json }
      brizu_minhas_confirmacoes: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_minhas_esperas: { Args: Record<PropertyKey, never>; Returns: Json }
      brizu_minhas_fichas: {
        Args: Record<PropertyKey, never>
        Returns: {
          aberta: boolean
          id: string
          shop_id: string
        }[]
      }
      brizu_minhas_gorjetas: { Args: { _shop_id: string }; Returns: Json }
      brizu_minhas_notas: { Args: { _com_downloads?: boolean }; Returns: Json }
      brizu_minhas_sessoes: { Args: { _ids: string[] }; Returns: string[] }
      brizu_mover_atendimento: {
        Args: {
          _appointment_id: string
          _confirmar_expediente?: boolean
          _confirmar_google?: boolean
          _confirmar_intervalo?: boolean
          _inicio_visto?: string
          _professional_id: string
          _profissional_visto?: string
          _starts_at: string
          _valor?: string
          _visto?: Json
        }
        Returns: Json
      }
      brizu_mover_horario_para_a_ficha: {
        Args: { _appointment_id: string; _para: string }
        Returns: undefined
      }
      brizu_movimentar_caixa: {
        Args: {
          _chave?: string
          _motivo?: string
          _session_id: string
          _tipo: string
          _valor_cents: number
        }
        Returns: Json
      }
      brizu_mudar_regra_de_faltas: {
        Args: { _ligada: boolean; _limite: number; _shop_id: string }
        Returns: Json
      }
      brizu_mudar_status_atendimento: {
        Args: { _appointment_id: string; _status: string }
        Returns: Json
      }
      brizu_nao_chamar_mais: {
        Args: { _client_id: string; _shop_id: string }
        Returns: undefined
      }
      brizu_nao_vou_hoje: {
        Args: { _motivo?: string; _professional_id: string }
        Returns: Json
      }
      brizu_nome_neste_horario: {
        Args: {
          _appointment_id: string
          _nome: string
          _sessao: string
          _user_id: string
        }
        Returns: boolean
      }
      brizu_nota_baixar: {
        Args: { _nota_id: string; _tipo: string }
        Returns: Json
      }
      brizu_nota_dia_do_contador_gravar: {
        Args: { _dia: number | null; _quem: string; _shop_id: string }
        Returns: boolean
      }
      brizu_nota_guardar: {
        Args: {
          _id: string
          _numero?: string | null
          _pdf_base64: string | null
          _xml: string | null
        }
        Returns: undefined
      }
      brizu_nota_pedir: {
        Args: {
          _comanda_id: string
          _documento: string | null
          _nome: string | null
          _quem: string
          _shop_id: string
        }
        Returns: string
      }
      brizu_nota_presa_avisada: {
        Args: { _shop_id: string }
        Returns: undefined
      }
      brizu_nota_resolver_fora: {
        Args: {
          _comanda_id: string
          _como: string
          _numero: string | null
          _quem: string
          _shop_id: string
        }
        Returns: string
      }
      brizu_nota_resolver_fora_desfazer: {
        Args: { _id: string; _quem: string; _shop_id: string }
        Returns: string
      }
      brizu_nota_resposta_gravar: {
        Args: {
          _parceiro: boolean | null
          _quem: string
          _shop_id: string
          _situacao: string | null
        }
        Returns: boolean
      }
      brizu_nota_resposta_ver: {
        Args: { _quem: string; _shop_id: string }
        Returns: Json
      }
      brizu_nota_resultado: {
        Args: {
          _detalhe: string | null
          _espera_segundos: number
          _id: string
          _id_no_emissor: string | null
          _motivo: string | null
          _reserva: string
          _resposta: string
        }
        Returns: boolean
      }
      brizu_nota_ver: {
        Args: { _comanda_id: string; _quem: string; _shop_id: string }
        Returns: Json
      }
      brizu_notas_a_baixar: {
        Args: { _limite: number }
        Returns: {
          ambiente: string
          chave_cifrada: string
          emissor: string
          falta_pdf: boolean
          falta_xml: boolean
          id: string
          id_no_emissor: string
          shop_id: string
        }[]
      }
      brizu_notas_conferir_ja: {
        Args: { _shop_id: string }
        Returns: undefined
      }
      brizu_notas_do_mes: {
        Args: {
          _antes_de: string | null
          _antes_id: string | null
          _grupo: string | null
          _mes: string | null
          _quem: string
          _shop_id: string
        }
        Returns: Json
      }
      brizu_notas_presas: { Args: Record<PropertyKey, never>; Returns: Json }
      brizu_notas_reservar: {
        Args: { _limite: number }
        Returns: {
          ambiente: string
          chave_cifrada: string
          cpf_ou_cnpj: string | null
          descricao: string
          dia_do_servico: string
          emissor: string
          estado: string
          id: string
          id_no_emissor: string | null
          nome_na_nota: string | null
          reserva: string
          shop_id: string
          valor_centavos: number
        }[]
      }
      brizu_numero_bloqueado: {
        Args: { _shop_id: string; _telefone: string }
        Returns: boolean
      }
      brizu_numero_da_ficha: { Args: { _client: string }; Returns: Json }
      brizu_numero_recebe: {
        Args: { _fone: string; _shop_id: string }
        Returns: boolean
      }
      brizu_numero_serve_para_troca: {
        Args: { _conta: string; _fone: string; _internet: string }
        Returns: string
      }
      brizu_o_que_segura_a_saida: {
        Args: { _pedidos: string[] }
        Returns: Json
      }
      brizu_oferecer_novo_horario: {
        Args: { _appointment_id: string }
        Returns: Json
      }
      brizu_ofertas_da_vaga: {
        Args: { _appointment_id: string; _shop_id: string }
        Returns: {
          cliente: string
          espera_id: string
          fuso: string
          inicio: string
          nome: string
          reserva_online: boolean
          servico: string
          slug: string
          telefone: string
        }[]
      }
      brizu_operador_da_agenda: {
        Args: { _shop_id: string; _user_id: string }
        Returns: boolean
      }
      brizu_pagamento_do_pacote: {
        Args: { _client_package_id: string }
        Returns: Json
      }
      brizu_pagar_comissoes: {
        Args: {
          _ate?: string
          _chave: string
          _comissoes?: string[]
          _desconto_cents: number
          _forma?: string
          _profissional_id: string
          _quantidade: number
          _saldo_cents?: number
          _shop_id: string
          _total_cents: number
        }
        Returns: Json
      }
      brizu_pagar_comissoes_com_adiantamento: {
        Args: {
          _ate?: string
          _comissoes?: string[]
          _desconto_cents: number
          _profissional_id: string
          _quantidade: number
          _saldo_cents: number
          _shop_id: string
          _total_cents: number
        }
        Returns: Json
      }
      brizu_pago_online_da_comanda: {
        Args: { _comanda_id: string; _shop_id: string }
        Returns: {
          contestado: boolean
          pago_cents: number
          perdida: boolean
        }[]
      }
      brizu_passar_o_caixa: {
        Args: {
          _contado_cents: number
          _explicacao?: string
          _para: string
          _session_id: string
        }
        Returns: Json
      }
      brizu_passkey_conta_por_email: {
        Args: { p_email: string }
        Returns: string
      }
      brizu_pedir_codigo_do_segundo_fator: {
        Args: { _codigo_hash: string; _sessao: string; _user_id: string }
        Returns: string
      }
      brizu_pedir_comissao: {
        Args: { _appointment_id: string; _texto?: string }
        Returns: Json
      }
      brizu_pedir_email_da_conta: {
        Args: { _codigo_hash: string; _email: string; _user_id: string }
        Returns: string
      }
      brizu_pedir_folga: {
        Args: {
          _fim: string
          _inicio: string
          _motivo?: string
          _professional_id: string
        }
        Returns: Json
      }
      brizu_pedir_prova_do_numero: {
        Args: { _shop_id: string; _telefone: string }
        Returns: Json
      }
      brizu_pedir_remocao_do_catalogo: {
        Args: {
          _consentimento: boolean
          _contato: string | null
          _motivo: string | null
          _slug: string
        }
        Returns: Json
      }
      brizu_pedir_saida_do_segundo_fator: {
        Args: { _sessao: string; _user_id: string }
        Returns: Json
      }
      brizu_pegar_avisos_de_saida: { Args: { _limite?: number }; Returns: Json }
      brizu_perfil_esconder: {
        Args: {
          _bloquear_agendamento: boolean
          _denuncia_id: string
          _o_que_corrigir: string
        }
        Returns: Json
      }
      brizu_perfil_indisponivel: { Args: { _slug: string }; Returns: boolean }
      brizu_perfil_mostrar: {
        Args: { _motivo: string; _profile_id: string }
        Returns: Json
      }
      brizu_perfis_escondidos: {
        Args: { _depois_em?: string | null; _depois_perfil?: string | null }
        Returns: Json
      }
      brizu_pix_cobre_hoje: { Args: { _shop_id: string }; Returns: boolean }
      brizu_plataforma_caminho_ate_assinar: {
        Args: { _ator: string; _dias: number }
        Returns: Json
      }
      brizu_plataforma_concluir_loja: {
        Args: { _ator: string; _chave: string; _dono: string }
        Returns: Json
      }
      brizu_plataforma_contestacoes: {
        Args: { _limite: number }
        Returns: {
          aberta_em: string
          contestacao: string
          encerrada_em: string | null
          loja: string
          loja_id: string
          motivo: string | null
          negativo_cents: number
          negativo_lido_em: string | null
          pede_pessoa: boolean
          prazo: string | null
          provas_enviadas_em: string | null
          repasse: string
          repasse_cents: number | null
          sem_ficha: boolean
          situacao: string
          tarifa_cents: number | null
          valor_cents: number
        }[]
      }
      brizu_plataforma_decidir_reivindicacao: {
        Args: {
          _ator: string
          _ator_email?: string
          _decisao: string
          _ip?: string
          _metodo: string
          _motivo: string
          _navegador?: string
          _pedido: string
        }
        Returns: {
          resultado: string
          shop_id: string
        }[]
      }
      brizu_plataforma_indicacoes: {
        Args: { _ator: string }
        Returns: {
          assinou: boolean
          criada_em: string
          indicado: string
          indicador: string
          motivo: string
          situacao: string
        }[]
      }
      brizu_plataforma_iniciar_loja: {
        Args: { _ator: string; _chave: string; _dados: Json }
        Returns: Json
      }
      brizu_plataforma_mudar_papeis: {
        Args: {
          _ator: string
          _ator_email?: string
          _conta: string
          _ip?: string
          _modo: string
          _motivo?: string
          _navegador?: string
          _papeis: string[]
        }
        Returns: Json
      }
      brizu_plataforma_numeros_das_lojas: {
        Args: { _lojas: string[] }
        Returns: {
          atendimentos: number
          clientes: number
          devolucoes_centavos: number
          dona_email: string | null
          dona_ultimo_login: string | null
          profissionais: number
          receitas_centavos: number
          shop_id: string
        }[]
      }
      brizu_plataforma_pedidos_de_reivindicacao: {
        Args: { _ator: string }
        Returns: {
          cidade: string
          criado_em: string
          email: string
          email_confirmado: boolean
          id: string
          mensagem: string
          nome: string
          pre_registration_id: string
          ramos: string[]
          slug: string
          telefone: string
          uf: string
        }[]
      }
      brizu_plataforma_resumo: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_plataforma_trocar_dona: {
        Args: {
          _ator: string
          _ator_email?: string
          _caminho: string
          _dona_esperada: string
          _ip?: string
          _motivo?: string
          _navegador?: string
          _nova_dona: string
          _shop_id: string
        }
        Returns: string
      }
      brizu_plataforma_uso_de_ia: {
        Args: { _mes: string }
        Returns: {
          audio_segundos: number
          cached_tokens: number
          caracteres: number
          chamadas: number
          completion_tokens: number
          feature: string
          model: string
          perdidos: number
          prompt_tokens: number
          provider: string
          sem_medida: number
          shop_id: string
        }[]
      }
      brizu_pode_encerrar: { Args: { _shop_id: string }; Returns: boolean }
      brizu_pode_enviar_oferta: {
        Args: { _client_id: string; _shop_id: string }
        Returns: boolean
      }
      brizu_pode_pedir_avaliacao: {
        Args: { _client_id: string; _shop_id: string }
        Returns: boolean
      }
      brizu_precos_diferentes: {
        Args: {
          _antes_de?: string
          _antes_id?: string
          _shop_id: string
          _tipo?: string
        }
        Returns: {
          cadastro_cents: number | null
          cobrado_cents: number
          comanda_id: string
          item: string
          item_id: string
          quando: string
          quantidade: number
          quem: string | null
        }[]
      }
      brizu_prever_recorrencia: {
        Args: { _count: number; _freq: string; _parent_id: string }
        Returns: Json
      }
      brizu_previa_da_troca_de_fuso: {
        Args: { _fuso: string; _shop_id: string }
        Returns: Json
      }
      brizu_previa_do_atraso: {
        Args: { _minutos: number; _professional_id: string }
        Returns: Json
      }
      brizu_profissional_do_atendimento: {
        Args: { _appointment_id: string; _user_id: string }
        Returns: boolean
      }
      brizu_publicar_termos: {
        Args: {
          _clausula_contestacao: boolean
          _exige_novo_aceite: boolean
          _resumo: string
          _texto: string
          _vale_desde: string
        }
        Returns: number
      }
      brizu_questionar_comissao: {
        Args: { _commission_id: string; _motivo: string; _texto?: string }
        Returns: Json
      }
      brizu_ramos_texto: { Args: { _ramos: string[] }; Returns: string }
      brizu_reabrir_cobranca_a_encerrar: {
        Args: {
          _ambiente: string
          _anterior: string
          _assinatura: string
          _shop_id: string
        }
        Returns: boolean
      }
      brizu_reavaliar_prontidao: { Args: { _limite?: number }; Returns: number }
      brizu_receber_clube: {
        Args: {
          _forma: string
          _pago_ate: string
          _pedido_id: string
          _subscription_id: string
        }
        Returns: Json
      }
      brizu_receber_prova_do_numero: {
        Args: { _shop_id: string; _telefone: string | null; _texto: string }
        Returns: string | null
      }
      brizu_reconciliar_campanhas_whatsapp: {
        Args: { _limite?: number }
        Returns: number
      }
      brizu_reconhecer_aparelho: {
        Args: { _segredo: string }
        Returns: undefined
      }
      brizu_recurso_liberado: {
        Args: { _feature: string; _shop_id: string }
        Returns: boolean
      }
      brizu_recusa_do_segundo_fator: {
        Args: { _user_id: string }
        Returns: string
      }
      brizu_reenviar_link_do_resgate: {
        Args: { _id: string }
        Returns: undefined
      }
      brizu_registrar_aviso_de_exclusao: {
        Args: { _id: string; _resultado: string }
        Returns: boolean
      }
      brizu_registrar_codigo_do_servidor: {
        Args: { _codigo: string; _user_id: string }
        Returns: boolean
      }
      brizu_registrar_contestacao: {
        Args: {
          _aberta_em: string
          _amount_cents: number
          _charge: string
          _lida_em: string
          _payment_intent: string
          _prazo: string
          _stripe_dispute_id: string
          _stripe_status: string
        }
        Returns: {
          loja_id: string
          pagamento_id: string
          situacao: string
        }[]
      }
      brizu_registrar_envio_do_aviso: {
        Args: {
          _id: string
          _mensagem?: Json
          _motivo?: string
          _resultado: string
        }
        Returns: boolean
      }
      brizu_registrar_envio_do_comprovante: {
        Args: {
          _id: string
          _mensagem?: Json
          _motivo?: string
          _resultado: string
        }
        Returns: boolean
      }
      brizu_registrar_envio_do_comunicado: {
        Args: {
          _id: string
          _mensagem?: Json
          _motivo?: string
          _resultado: string
        }
        Returns: boolean
      }
      brizu_registrar_envio_do_retorno: {
        Args: { _id: string; _motivo?: string; _resultado: string }
        Returns: boolean
      }
      brizu_registrar_estorno_do_painel: {
        Args: {
          _amount_cents: number
          _motivo: string
          _payment_intent: string
          _repasse_cents: number
          _stripe_refund_id: string
          _stripe_status: string
        }
        Returns: {
          loja_id: string
          pagamento_id: string
          repasse_a_refazer_cents: number
          situacao: string
        }[]
      }
      brizu_registrar_link_do_servidor: {
        Args: { _token: string }
        Returns: boolean
      }
      brizu_registrar_mensagem_do_resgate: {
        Args: { _enviada: boolean; _id: string }
        Returns: undefined
      }
      brizu_registrar_tentativa_google: {
        Args: { p_nonce: string; p_professional: string }
        Returns: undefined
      }
      brizu_registro_do_teste_gratis: {
        Args: { _user_id: string }
        Returns: {
          dado: string
          guardado_ate: string
          usado_em: string
        }[]
      }
      brizu_registro_gravar: {
        Args: {
          _appointment_id: string
          _area?: string
          _corrige_id?: string
          _feito: string
          _motivo_correcao?: string
          _observacao?: string
          _parametros?: string
          _produtos?: Json
          _retorno_em?: string
          _retorno_motivo?: string
        }
        Returns: Json
      }
      brizu_registro_ler: {
        Args: {
          _apos_id?: string
          _appointment_id?: string
          _client_id: string
        }
        Returns: Json
      }
      brizu_regra_de_faltas: { Args: { _shop_id: string }; Returns: Json }
      brizu_relatorio_da_loja: {
        Args: { _ate: string; _de: string; _shop_id: string }
        Returns: Json
      }
      brizu_remover_bloqueios_google: {
        Args: {
          _ids: string[]
          _professional_id: string
          _shop_id: string
          _time_max: string
          _time_min: string
          _trava: string
        }
        Returns: string[]
      }
      brizu_remover_chave: {
        Args: { _chave: string; _sessao: string; _user_id: string }
        Returns: string
      }
      brizu_renovar_ativacao_pix: {
        Args: { _dono: string; _shop_id: string }
        Returns: boolean
      }
      brizu_renovar_reserva_contato: {
        Args: { p_client: string; p_reserva: string }
        Returns: boolean
      }
      brizu_renovar_trava: {
        Args: { p_dono: string; p_nome: string; p_segundos: number }
        Returns: boolean
      }
      brizu_reparar_rotina_renovacao_google: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      brizu_repasse_feito: {
        Args: {
          _bruto_cents: number
          _repasse_id: string
          _stripe_id: string
          _taxa_cents: number
        }
        Returns: boolean
      }
      brizu_repasse_recusado: {
        Args: { _motivo: string; _repasse_id: string }
        Returns: undefined
      }
      brizu_repasse_vai_sair: {
        Args: { _repasse_id: string }
        Returns: boolean
      }
      brizu_repasses_a_fazer: {
        Args: { _limite: number }
        Returns: {
          bruto_cents: number
          contestacao: string | null
          destino: string
          estorno: string | null
          payment_intent: string
          recusas: number
          repasse_id: string
          taxa_cents: number | null
          tipo: string
        }[]
      }
      brizu_repetir_metas: {
        Args: { _mes: string; _shop_id: string }
        Returns: number
      }
      brizu_reservar_apagar_fora: {
        Args: { _limite?: number }
        Returns: {
          ambiente: string
          client_id: string
          conta: string
          id: string
          professional_id: string
          referencia: string
          reserva: string
          shop_id: string
          tipo: string
        }[]
      }
      brizu_reservar_avisos: {
        Args: { _contas: string[]; _evento: string }
        Returns: string[]
      }
      brizu_reservar_cobrancas_a_encerrar: {
        Args: { _limite?: number; _shop_id?: string }
        Returns: {
          ambiente: string
          anterior: string
          id: string
          nome_da_loja: string | null
          referencia: string
          reserva: string
          shop_id: string
          tentativas: number
          tipo: string
        }[]
      }
      brizu_reservar_com_prova: {
        Args: {
          _atendido_nome?: string
          _auth_user_id?: string
          _declaracao_versao?: string
          _ends_at: string
          _guest_email?: string
          _guest_name: string
          _guest_phone: string
          _idempotency_key?: string
          _notes?: string
          _pedido: string
          _professional_id: string
          _segredo: string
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
      brizu_reservar_contato_google: {
        Args: {
          p_client: string
          p_conta: string
          p_professional: string
          p_shop: string
        }
        Returns: string
      }
      brizu_reservar_devolucao_do_plano: {
        Args: {
          _ambiente: string
          _assinatura: string
          _escolha: string
          _fatura: string
          _ja_devolvido_cents: number
          _meio: string
          _motivo: string
          _pagamento: string
          _pago_cents: number
          _pedido: string
          _periodo_fim: string
          _periodo_inicio: string
          _por: string
          _shop_id: string
          _valor_cents: number
        }
        Returns: boolean
      }
      brizu_reservar_encerramento_google: {
        Args: { _limite?: number }
        Returns: {
          access_expira_em: string
          access_token_enc: string
          calendar_id: string
          canal_id: string
          canal_recurso: string
          criado_em: string
          id: string
          professional_id: string
          refresh_token_enc: string
          reserva: string
          so_contatos: boolean
        }[]
      }
      brizu_reservar_estorno: {
        Args: {
          _amount_cents: number
          _chave: string
          _devolver_taxa: boolean
          _payment_id: string
          _requested_by: string | null
        }
        Returns: {
          amount_cents: number
          criado: boolean
          id: string
          status: string
        }[]
      }
      brizu_reservar_meio: {
        Args: {
          _ate: string
          _dono: string
          _gateway: string
          _shop_id: string
        }
        Returns: boolean
      }
      brizu_reservar_renovacao_google: {
        Args: { _limite: number; _so_canal?: boolean; _vence_antes_de: string }
        Returns: {
          precisa_canal: boolean
          professional_id: string
          reserva: string
        }[]
      }
      brizu_resgatar_cupom_no_agendamento: {
        Args: { _appointment_id: string; _code: string }
        Returns: {
          discount_cents: number
          ok: boolean
          price: number
          reason: string
        }[]
      }
      brizu_resgates_da_plataforma: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_resgates_para_mim: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_resolver_pedido_de_remocao: {
        Args: {
          _ator: string
          _decisao: string
          _motivo: string | null
          _pedido: string
        }
        Returns: string
      }
      brizu_responder_aparelho: {
        Args: { _aparelho: string; _fui_eu: boolean }
        Returns: string
      }
      brizu_responder_cadastro: {
        Args: {
          _agenda: string | null
          _pessoas: string | null
          _problema: string | null
          _shop_id: string
        }
        Returns: undefined
      }
      brizu_responder_pedido_de_comissao: {
        Args: { _centavos?: number; _pedido_id: number; _resposta: string }
        Returns: Json
      }
      brizu_resposta_a_conferir: {
        Args: { _conversation_id: string; _shop_id: string; _telefone: string }
        Returns: boolean
      }
      brizu_resposta_automatica: {
        Args: { _external_id: string; _shop_id: string }
        Returns: boolean
      }
      brizu_resposta_automatica_vale: {
        Args: { _message_id: string; _shop_id: string }
        Returns: boolean
      }
      brizu_resumo_das_unidades: {
        Args: { _ate: string; _de: string }
        Returns: Json
      }
      brizu_reter_pagamento_tardio: {
        Args: { _appointment_id: string }
        Returns: boolean
      }
      brizu_retirar_pedido_de_comissao: {
        Args: { _pedido_id: number }
        Returns: boolean
      }
      brizu_retirar_questionamento: {
        Args: { _questionamento_id: number }
        Returns: boolean
      }
      brizu_retorno_automatico: { Args: { _shop_id: string }; Returns: Json }
      brizu_retorno_do_atendimento: {
        Args: { _appointment_id: string }
        Returns: Json
      }
      brizu_retornos_a_enviar: { Args: { _limite: number }; Returns: Json }
      brizu_revogar_convite_de_posse: {
        Args: { _shop_id: string }
        Returns: number
      }
      brizu_revogar_override: {
        Args: {
          _ambientes: string[]
          _assinatura: string
          _ciclo: string
          _motivo: string
          _override_id: string
          _plano: string
          _por: string
          _preco: string
          _situacao: string
        }
        Returns: Json
      }
      brizu_saida_do_segundo_fator: {
        Args: { _user_id: string }
        Returns: Json
      }
      brizu_saidas_da_equipe: { Args: { _shop_id: string }; Returns: Json }
      brizu_sair_da_equipe: { Args: { _shop_id: string }; Returns: undefined }
      brizu_sair_da_fila: { Args: { _id: string }; Returns: boolean }
      brizu_sair_das_ofertas: {
        Args: { _shop_id: string; _telefone: string }
        Returns: Json
      }
      brizu_sair_pelo_link: { Args: { _token: string }; Returns: boolean }
      brizu_saldo_negativo_da_loja: {
        Args: { _shop_id: string }
        Returns: {
          leitura_falhou: boolean
          lido_em: string | null
          negativo_cents: number
        }[]
      }
      brizu_saldos_a_ler: {
        Args: { _limite: number }
        Returns: {
          conta: string
          loja_id: string
        }[]
      }
      brizu_salvar_dia_especial: {
        Args: {
          _dia: string
          _horario: Json
          _shop_id: string
          _versao: number
          _vistos?: string
        }
        Returns: Json
      }
      brizu_salvar_ficha: {
        Args: {
          _aniversario?: string
          _email?: string
          _ficha_id: string
          _nome: string
          _observacao?: string
          _versao: string
        }
        Returns: string
      }
      brizu_salvar_horario_do_profissional: {
        Args: {
          _dias: Json
          _professional_id: string
          _versao: number
          _vistos?: string
        }
        Returns: Json
      }
      brizu_saude_da_fila_da_sofia: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_segundo_fator_da_conta: {
        Args: { _user_id: string }
        Returns: string
      }
      brizu_segundo_fator_pendente: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      brizu_segurar_conversas_contestadas: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      brizu_sem_comissao_da_loja: { Args: { _shop_id: string }; Returns: Json }
      brizu_sem_comissao_minhas: { Args: { _shop_id: string }; Returns: Json }
      brizu_servico_do_clube_na_comanda: {
        Args: { _comanda_id: string; _shop_id: string }
        Returns: string
      }
      brizu_servico_na_nota_gravar: {
        Args: {
          _codigo: string | null
          _quem: string
          _service_id: string
          _shop_id: string
          _texto: string | null
        }
        Returns: string
      }
      brizu_servicos_sem_quem_fez: { Args: { _shop_id: string }; Returns: Json }
      brizu_sessao_da_comanda: { Args: { _comanda_id: string }; Returns: Json }
      brizu_sessao_da_conferencia: {
        Args: { _sessao: string }
        Returns: undefined
      }
      brizu_sessao_em_recuperacao: {
        Args: { _user_id: string }
        Returns: string | null
      }
      brizu_sessao_pela_equipe: {
        Args: { _appointment_id: string }
        Returns: Json
      }
      brizu_sessao_por_chave: {
        Args: { _sessao: string; _user_id: string }
        Returns: boolean
      }
      brizu_sessao_ve: {
        Args: { _client: string; _em: string }
        Returns: boolean
      }
      brizu_sessao_ve_desde: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      brizu_sessao_viva: { Args: Record<PropertyKey, never>; Returns: boolean }
      brizu_sinal_do_atendimento: {
        Args: { _appointment_id: string }
        Returns: number
      }
      brizu_sitemap_do_marketplace: {
        Args: {
          _maximo_de_lugares: number
          _maximo_de_perfis: number
          _slugs_reservados: string[]
          _tipos: string[]
        }
        Returns: Json
      }
      brizu_situacao_apagar_fora: {
        Args: Record<PropertyKey, never>
        Returns: {
          com_falha: number
          esperando: number
          google_ligada: boolean
          na_fila: number
          sem_acesso: number
          stripe_ligada: boolean
        }[]
      }
      brizu_situacao_da_prova: {
        Args: { _pedido: string; _segredo: string; _shop_id?: string }
        Returns: string
      }
      brizu_situacao_do_numero: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_situacao_do_teste_gratis: {
        Args: { _shop_id: string }
        Returns: string | null
      }
      brizu_situacao_encerramento_google: {
        Args: Record<PropertyKey, never>
        Returns: {
          guardadas: number
          ligada: boolean
          pendentes: number
          presas: number
          sem_acesso: number
        }[]
      }
      brizu_slug_cidade: { Args: { _cidade: string }; Returns: string }
      brizu_sms_da_troca: {
        Args: { _numero: string; _usuario: string }
        Returns: string
      }
      brizu_sofia_cancelar_confirmacao_acao: {
        Args: {
          _nonce: string
          _shop_id: string
          _thread_id: string
          _user_id: string
        }
        Returns: boolean
      }
      brizu_sofia_cancelar_confirmacao_envio: {
        Args: {
          _nonce: string
          _shop_id: string
          _thread_id: string
          _user_id: string
        }
        Returns: boolean
      }
      brizu_sofia_confirmacao_para_equipe: {
        Args: { p_id: string; p_lock_token: string }
        Returns: boolean
      }
      brizu_sofia_consumir_confirmacao_acao: {
        Args: {
          _nonce: string
          _shop_id: string
          _thread_id: string
          _user_id: string
        }
        Returns: {
          acao: string
          contexto: string
          motivo: string
          ok: boolean
          pedido: Json
          resultado: Json
        }[]
      }
      brizu_sofia_consumir_confirmacao_envio: {
        Args: {
          _nonce: string
          _shop_id: string
          _thread_id: string
          _user_id: string
        }
        Returns: {
          conteudo_hash: string
          destino: string
          motivo: string
          ok: boolean
          substituto: string
          substituto_vence_em: string
          texto: string
        }[]
      }
      brizu_sofia_contexto_da_acao_valido: {
        Args: {
          _contexto: string
          _shop_id: string
          _thread_id: string
          _user_id: string
        }
        Returns: boolean
      }
      brizu_sofia_devolvido: {
        Args: { _desde: string; _shop_id: string }
        Returns: number
      }
      brizu_sofia_emitir_confirmacao_acao: {
        Args: {
          _acao: string
          _contexto: string
          _pedido: Json
          _shop_id: string
          _thread_id: string
          _user_id: string
        }
        Returns: {
          nonce: string
          pedido_hash: string
          vence_em: string
        }[]
      }
      brizu_sofia_emitir_confirmacao_envio: {
        Args: {
          _destino: string
          _shop_id: string
          _substitui_nonce?: string
          _texto: string
          _thread_id: string
          _user_id: string
        }
        Returns: {
          conteudo_hash: string
          destino: string
          nonce: string
          vence_em: string
        }[]
      }
      brizu_sofia_hash_conteudo_envio: {
        Args: { _destino: string; _texto: string }
        Returns: string
      }
      brizu_sofia_hash_pedido_acao: {
        Args: { _acao: string; _pedido: Json }
        Returns: string
      }
      brizu_sofia_liberar_envio: {
        Args: { p_id: string; p_lock_token: string }
        Returns: boolean
      }
      brizu_sofia_pode_enviar_whatsapp: {
        Args: { _shop_id: string; _thread_id: string; _user_id: string }
        Returns: boolean
      }
      brizu_sofia_proposta_agir: {
        Args: {
          _conversation_id: string
          _mensagem_id: string
          _posicao: number
          _shop_id: string
        }
        Returns: string
      }
      brizu_sofia_proposta_consumir: {
        Args: {
          _cancelam: string[]
          _conversation_id: string
          _marcam: string[]
          _mensagem_id: string
          _shop_id: string
        }
        Returns: {
          itens: Json
          situacao: string
        }[]
      }
      brizu_sofia_proposta_emitir: {
        Args: {
          _client_id: string
          _conversation_id: string
          _itens: Json
          _shop_id: string
        }
        Returns: string
      }
      brizu_sofia_proposta_enviada: {
        Args: { _externos: string[]; _proposta_id: string }
        Returns: boolean
      }
      brizu_sofia_proposta_reservar: {
        Args: {
          _conversation_id: string
          _execucao: string
          _mensagem_id: string
          _notes: string
          _pessoa: string
          _posicao: number
          _shop_id: string
        }
        Returns: {
          atendidos: Json
          erro: string
          ok: boolean
          pacote_consumido: boolean
          pacote_erro: string
          profissional_id: string
          reserva_id: string
          sessoes_restantes: number
          situacao: string
          status_reserva: string
        }[]
      }
      brizu_sofia_receita_atendimentos: {
        Args: { _desde: string; _shop_id: string }
        Returns: {
          concluidos: number
          receita: number
        }[]
      }
      brizu_sofia_registrar_acao: {
        Args: { p_confirmacao?: string; p_id: string; p_lock_token: string }
        Returns: boolean
      }
      brizu_sofia_registrar_resultado_acao: {
        Args: {
          _nonce: string
          _resultado: Json
          _shop_id: string
          _thread_id: string
          _user_id: string
        }
        Returns: boolean
      }
      brizu_sofia_reservar_envio: {
        Args: {
          p_em_andamento_s: number
          p_id: string
          p_lock_token: string
          p_mensagem_id: string
        }
        Returns: string
      }
      brizu_sofia_resposta_no_prazo: {
        Args: { p_id: string; p_lock_token: string; p_modo?: string }
        Returns: boolean
      }
      brizu_soltar_ativacao_pix: {
        Args: { _dono: string; _shop_id: string }
        Returns: undefined
      }
      brizu_soltar_reserva_sem_cobranca: {
        Args: { _appointment_id: string; _client_id: string; _shop_id: string }
        Returns: string
      }
      brizu_soltar_trava: {
        Args: { p_dono: string; p_nome: string }
        Returns: undefined
      }
      brizu_suporte_abrir: {
        Args: {
          _ator: string
          _ip: string | null
          _motivo: string
          _navegador: string | null
          _shop_id: string
        }
        Returns: string
      }
      brizu_suporte_consultou_cobranca: {
        Args: {
          _ator: string
          _ip: string | null
          _navegador: string | null
          _shop_id: string
        }
        Returns: undefined
      }
      brizu_suporte_da_conta: {
        Args: { _quem: string }
        Returns: {
          aberta: boolean
          criada_em: string
          encerrada_em: string | null
          id: string
          loja: string | null
          motivo: string
          na_minha_conta: boolean
          vale_ate: string
        }[]
      }
      brizu_suporte_encerrar: {
        Args: { _id: string; _pelo_suporte?: boolean; _quem: string }
        Returns: boolean
      }
      brizu_suporte_ficha: {
        Args: { _ator: string; _shop_id: string }
        Returns: Json
      }
      brizu_suporte_ligar: {
        Args: { _id: string; _sessao: string }
        Returns: string
      }
      brizu_suporte_preparar: {
        Args: {
          _ator: string
          _ator_sessao: string
          _ip?: string
          _loja: string | null
          _motivo: string
          _navegador?: string
          _usuario: string
        }
        Returns: Json
      }
      brizu_suporte_situacao: {
        Args: Record<PropertyKey, never>
        Returns: {
          id: string
          loja: string | null
          loja_id: string | null
          vale_ate: string
        }[]
      }
      brizu_tarefas_do_resgate: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      brizu_telefone_da_vitrine: { Args: { _shop_id: string }; Returns: string | null }
      brizu_tentar_trava: {
        Args: { p_nome: string; p_segundos: number }
        Returns: string | null
      }
      brizu_tentativa_do_fator: {
        Args: { _acao: string; _ip: string; _sessao: string; _user_id: string }
        Returns: string
      }
      brizu_terminar_envio_google: {
        Args: { p_id: string }
        Returns: undefined
      }
      brizu_terminar_releitura_google: {
        Args: { _id: string; _ok: boolean; _professional_id: string }
        Returns: boolean
      }
      brizu_termos_da_loja: { Args: { _shop_id: string }; Returns: Json }
      brizu_termos_situacao: { Args: { _pagina?: number }; Returns: Json }
      brizu_tirar_comissao_devolvida: {
        Args: {
          _comissao_id: string
          _motivo: string
          _situacao: string
          _valor_cents: number
        }
        Returns: Json
      }
      brizu_tirar_do_ar: {
        Args: { _medida: string; _motivo: string; _shop_id: string }
        Returns: string
      }
      brizu_tirar_indicacao: { Args: { _shop_id: string }; Returns: boolean }
      brizu_titular_da_ficha: { Args: { _client: string }; Returns: Json }
      brizu_tomar_ativacao_pix: {
        Args: { _dono: string; _shop_id: string }
        Returns: boolean
      }
      brizu_tomar_criacao_checkout: {
        Args: { _dono: string; _id: string; _rodada: number }
        Returns: boolean
      }
      brizu_trocar_fuso_da_loja: {
        Args: { _fuso: string; _shop_id: string; _versao: string }
        Returns: Json
      }
      brizu_trocar_servico: {
        Args: {
          _appointment_id: string
          _confirmar_expediente?: boolean
          _confirmar_google?: boolean
          _service_id: string
          _servico_visto: string
          _valor?: string
          _visto?: Json
        }
        Returns: Json
      }
      brizu_turnos_do_caixa: { Args: { _shop_id: string }; Returns: Json }
      brizu_usar_codigo_de_recuperacao: {
        Args: { _codigo_hash: string; _sessao: string; _user_id: string }
        Returns: number | null
      }
      brizu_usar_sessao_do_pacote: {
        Args: {
          _client_package_id: string
          _pedido_id: string
          _professional_id?: string
          _service_id?: string
        }
        Returns: {
          error: string
          ja_usada: boolean
          ok: boolean
          sessions_left: number
        }[]
      }
      brizu_uso_das_licencas: {
        Args: { _desde: string }
        Returns: {
          agendamentos: number
          excesso_ate: string | null
          id: string
          name: string
          plan: string
          plan_status: string
          profissionais_ativos: number
          profissionais_limite: number | null
          suspensa_em: string | null
        }[]
      }
      brizu_usuarios_da_plataforma: {
        Args: {
          _busca?: string
          _deslocamento?: number
          _limite?: number
          _papel?: string
        }
        Returns: {
          avatar_url: string | null
          banned_until: string | null
          created_at: string
          email: string | null
          full_name: string | null
          id: string
          last_sign_in_at: string | null
          phone: string | null
          total: number
        }[]
      }
      brizu_valor_da_falta: {
        Args: { _charge_percent: number; _service_value: number }
        Returns: number
      }
      brizu_venda_de_pacotes: { Args: { _shop_id: string }; Returns: Json }
      brizu_venda_online_liberada: {
        Args: { _shop_id: string }
        Returns: boolean
      }
      brizu_vendas_sem_estoque: { Args: { _shop_id: string }; Returns: Json }
      brizu_vender_pacote: {
        Args: {
          _client_id: string
          _formas?: Json
          _package_id: string
          _payment_method: string
          _pedido_id: string
          _price_paid_cents?: number
          _shop_id: string
        }
        Returns: {
          caixa_ligado: boolean
          client_package_id: string
          erro: string
          finance_entry_id: string
          ja_vendido: boolean
          ok: boolean
        }[]
      }
      brizu_ver_desfazer_conclusao: {
        Args: { _appointment_id: string }
        Returns: Json
      }
      brizu_vitrine_da_loja: {
        Args: { _profile_id?: string; _slug: string }
        Returns: Json
      }
      brizu_whatsapp_cancelar: {
        Args: {
          _appointment_id: string
          _motivo?: string
          _shop_id: string
          _telefone: string
        }
        Returns: string
      }
      brizu_whatsapp_concluir_envio: {
        Args: {
          _external_id: string
          _provider_message_id: string
          _shop_id: string
        }
        Returns: boolean
      }
      brizu_whatsapp_de_quem_administra: {
        Args: { _fone: string }
        Returns: boolean
      }
      brizu_whatsapp_iniciar_envio: {
        Args: { _external_id: string; _shop_id: string; _tentativa: number }
        Returns: boolean
      }
      brizu_whatsapp_liberar_envio: {
        Args: { _external_id: string; _motivo: string; _shop_id: string }
        Returns: boolean
      }
      brizu_whatsapp_liberar_incerto: {
        Args: { _external_id: string; _motivo: string; _shop_id: string }
        Returns: boolean
      }
      brizu_whatsapp_marcar_incerto: {
        Args: { _external_id: string; _motivo: string; _shop_id: string }
        Returns: boolean
      }
      brizu_whatsapp_remarcar: {
        Args: {
          _appointment_id: string
          _shop_id: string
          _starts_at: string
          _telefone: string
        }
        Returns: string
      }
      brizu_whatsapp_reservar_envio: {
        Args: { _external_id: string; _shop_id: string }
        Returns: {
          provider_message_id: string
          situacao: string
          tentativa: number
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
      can_manage_inventory: { Args: { _shop_id: string }; Returns: boolean }
      cancel_appointment: {
        Args: { _appointment_id: string; _reason?: string }
        Returns: {
          error: string
          ok: boolean
        }[]
      }
      cancelar_pedido_de_midia_whatsapp: {
        Args: { _conversation_id: string; _pedido_id: string }
        Returns: string
      }
      capture_evolution_status_probe: {
        Args: { _shop_id: string }
        Returns: Json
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
      claim_evolution_instance_operation: {
        Args: {
          _instance_name: string
          _intent: string
          _lease_seconds?: number
          _shop_id: string
          _token: string
        }
        Returns: Json
      }
      claim_outbox_events: {
        Args: { p_batch_size?: number }
        Returns: {
          aggregate_id: string
          attempt_count: number
          channel: string
          claim_token: string | null
          claimed_at: string | null
          confirmacao_unica: boolean
          created_at: string
          delivery_started_at: string | null
          event_id: string
          event_type: Database["public"]["Enums"]["domain_event_type"]
          id: string
          last_error: string | null
          lease_expires_at: string | null
          max_attempts: number
          next_attempt_at: string | null
          payload: NonNullable<Json>
          processed_at: string | null
          status: Database["public"]["Enums"]["outbox_status"]
          tenant_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "outbox_events"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_sofia_dispatch_outbox: {
        Args: { p_batch_size?: number }
        Returns: {
          acao_feita_em: string | null
          attempts: number
          conversation_id: string
          created_at: string
          dispatched_at: string | null
          enviando_desde: string | null
          envio_mensagem_id: string | null
          envio_token: string | null
          event_type: string
          id: string
          idempotency_key: string
          last_error: string | null
          lock_token: string | null
          locked_at: string | null
          max_attempts: number
          message_id: string
          next_attempt_at: string | null
          payload: NonNullable<Json>
          shop_id: string
          status: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "sofia_dispatch_outbox"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      claim_whatsapp_delivery_outbox: {
        Args: { p_batch_size?: number }
        Returns: {
          attempts: number
          body: string
          conversation_id: string
          created_at: string
          delivered_at: string | null
          id: string
          last_error: string | null
          lock_token: string | null
          locked_at: string | null
          max_attempts: number
          message_id: string
          next_attempt_at: string | null
          phone: string
          provider_external_id: string | null
          shop_id: string
          status: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "whatsapp_delivery_outbox"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      cleanup_expired_appointment_holds: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      cleanup_idempotency_records: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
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
      cleanup_sofia_customer_profiles: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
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
      complete_appointment_with_consumption: {
        Args: { _appointment_id: string; _recorded_by: string }
        Returns: {
          appointment_id: string
          consumptions_created: number
          idempotent_hit: boolean
          stock_movements_created: number
        }[]
      }
      complete_barber_onboarding: {
        Args: { _shop_id: string }
        Returns: string
      }
      complete_beauty_onboarding: {
        Args: { _shop_id: string }
        Returns: string
      }
      complete_sofia_dispatch_outbox: {
        Args: { p_id: string; p_lock_token: string }
        Returns: boolean
      }
      complete_whatsapp_delivery_outbox: {
        Args: {
          p_id: string
          p_lock_token: string
          p_provider_external_id?: string
        }
        Returns: boolean
      }
      concluir_pedido_de_exclusao: {
        Args: {
          _ator: string
          _ator_email?: string
          _cancelar_horarios?: boolean
          _pedido_id: string
          _so_conferir?: boolean
        }
        Returns: string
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
      create_beauty_shop_with_owner: {
        Args: { _name: string; _phone?: string; _slug: string }
        Returns: string
      }
      desativar_token_aparelho: {
        Args: { p_token: string; p_user: string }
        Returns: number
      }
      dz23_ack_whatsapp_campaign_delivery: {
        Args: {
          _external_id: string
          _outbox_event_id: string
          _recipient_id: string
        }
        Returns: boolean
      }
      dz23_beauty_record_eye_service: {
        Args: {
          _appointment_id: string
          _client_id: string
          _mapping_id: string
          _metadata: Json
          _notes: string
          _shop_id: string
          _type: string
        }
        Returns: string
      }
      dz23_beauty_record_nail_extension: {
        Args: {
          _applied_at: string
          _client_id: string
          _extension_type: string
          _metadata: Json
          _nail_service_record_id: string
          _shop_id: string
        }
        Returns: string
      }
      dz23_beauty_record_nail_service: {
        Args: {
          _appointment_id: string
          _client_id: string
          _maintenance_due_at: string
          _metadata: Json
          _notes: string
          _shop_id: string
        }
        Returns: string
      }
      dz23_beauty_record_procedure: {
        Args: {
          _appointment_id: string
          _client_id: string
          _metadata: Json
          _notes: string
          _protocol_template_id: string
          _session_number: number
          _shop_id: string
        }
        Returns: string
      }
      dz23_begin_whatsapp_campaign_delivery: {
        Args: {
          _claim_token: string
          _outbox_event_id: string
          _preflight_only?: boolean
          _recipient_id: string
        }
        Returns: {
          message: string
          phone: string
          shop_id: string
        }[]
      }
      dz23_blog_quality_gate: {
        Args: { _post_id: string }
        Returns: {
          failures: string[]
          passed: boolean
        }[]
      }
      dz23_can_manage_beauty_schedule: {
        Args: { _shop_id: string }
        Returns: boolean
      }
      dz23_can_write: { Args: { _shop_id: string }; Returns: boolean }
      dz23_can_write_beauty_record: {
        Args: { _shop_id: string }
        Returns: boolean
      }
      dz23_cancel_comanda: {
        Args: { _comanda_id: string; _shop_id: string }
        Returns: {
          ok: boolean
          reason: string
        }[]
      }
      dz23_catalog_state: {
        Args: { _pre_registration_id?: string; _shop_id?: string }
        Returns: string
      }
      dz23_claim_whatsapp_campaign_recipient: {
        Args: { _campaign_id: string }
        Returns: {
          message: string
          phone: string
          recipient_id: string
          shop_id: string
        }[]
      }
      dz23_close_cash_session: {
        Args: {
          _closing_amount_cents: number
          _notes?: string
          _session_id: string
        }
        Returns: {
          difference_cents: number
          expected_cents: number
          ok: boolean
          reason: string
        }[]
      }
      dz23_close_comanda: {
        Args: {
          _comanda_id: string
          _coupon_code?: string
          _created_by?: string
          _discount_cents?: number
          _formas?: Json
          _gorjetas?: Json
          _pago_online_esperado?: number
          _payment_method: string
          _shop_id: string
        }
        Returns: {
          cash_linked: boolean
          coupon_error: string
          discount_cents: number
          ok: boolean
          pago_online_cents: number
          reason: string
          sobra_online_cents: number
          total_cents: number
        }[]
      }
      dz23_coupon_discount: {
        Args: { _kind: string; _subtotal_cents: number; _value: number }
        Returns: number
      }
      dz23_fail_whatsapp_campaign_delivery: {
        Args: {
          _outbox_event_id: string
          _reason: string
          _recipient_id: string
        }
        Returns: boolean
      }
      dz23_finish_whatsapp_campaign: {
        Args: { _campaign_id: string }
        Returns: boolean
      }
      dz23_has_entitlement: {
        Args: { _feature: string; _shop_id: string }
        Returns: boolean
      }
      dz23_mark_whatsapp_campaign_delivery_uncertain: {
        Args: {
          _outbox_event_id: string
          _reason: string
          _recipient_id: string
        }
        Returns: boolean
      }
      dz23_open_comanda: {
        Args: { _client_id?: string; _shop_id: string }
        Returns: {
          appointment_id: string | null
          client_id: string | null
          closed_at: string | null
          created_at: string
          discount_cents: number
          id: string
          notes: string | null
          opened_at: string
          opened_by: string | null
          pago_online_cents: number
          payment_method: string | null
          professional_id: string | null
          shop_id: string
          status: string
          total_cents: number
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "comandas"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      dz23_pay_commissions: {
        Args: { _commission_ids: string[] }
        Returns: {
          id: string
          paid_at: string
          status: string
        }[]
      }
      dz23_plan_state: {
        Args: { _shop_id: string }
        Returns: {
          access: string
          in_trial: boolean
          status: string
          tier: string
          trial_ends_at: string
          vertical: string
        }[]
      }
      dz23_platform_inventory: {
        Args: Record<PropertyKey, never>
        Returns: {
          id: string
          name: string
          professionals: number
          services: number
          status: string
          vertical: string
        }[]
      }
      dz23_prereg_quality: {
        Args: { _pre_registration_id: string }
        Returns: {
          issues: string[]
          score: number
        }[]
      }
      dz23_publish_blog_post: {
        Args: { _post_id: string; _publish_at?: string }
        Returns: {
          changed: boolean
          failures: string[]
          ok: boolean
          status: string
        }[]
      }
      dz23_queue_whatsapp_message: {
        Args: {
          _body: string
          _conversation_id: string
          _request_id: string
          _shop_id: string
        }
        Returns: {
          deduplicated: boolean
          message_id: string
          message_status: string
        }[]
      }
      dz23_reconcile_whatsapp_campaign_delivery: {
        Args: {
          _evidence: string
          _provider_reference: string
          _recipient_id: string
          _resolution: string
        }
        Returns: boolean
      }
      dz23_record_cash_entry: {
        Args: {
          _amount_cents: number
          _description?: string
          _kind: string
          _payment_method?: string
          _session_id: string
          _shop_id: string
        }
        Returns: {
          amount_cents: number
          created_at: string
          description: string
          entry_date: string
          id: string
          kind: string
          payment_method: string
        }[]
      }
      dz23_redeem_coupon: {
        Args: {
          _appointment_id?: string
          _client_id?: string
          _code: string
          _comanda_id?: string
          _shop_id: string
          _subtotal_cents: number
        }
        Returns: {
          discount_cents: number
          ok: boolean
          reason: string
          redemption_id: string
        }[]
      }
      dz23_remove_comanda_item: {
        Args: { _item_id: string; _shop_id: string }
        Returns: {
          ok: boolean
          reason: string
          total_cents: number
        }[]
      }
      dz23_replace_professional_schedule: {
        Args: { _days: Json; _professional_id: string; _shop_id: string }
        Returns: Json
      }
      dz23_save_beauty_professional_profile: {
        Args: {
          _active: boolean
          _create: boolean
          _name: string
          _photo_url: string
          _professional_id: string
          _service_ids: string[]
          _set_photo_url: boolean
          _set_service_ids: boolean
          _set_specialty: boolean
          _shop_id: string
          _specialty: string
        }
        Returns: Json
      }
      dz23_set_client_archived: {
        Args: { _archived: boolean; _client_id: string; _shop_id: string }
        Returns: {
          archived_at: string
          client_id: string
        }[]
      }
      dz23_set_club_subscription_status: {
        Args: { _status: string; _subscription_id: string }
        Returns: boolean
      }
      dz23_shop_ready_for_booking: {
        Args: { _shop_id: string }
        Returns: boolean
      }
      dz23_start_club_subscription: {
        Args: { _client_id: string; _plan_id: string; _shop_id: string }
        Returns: string
      }
      dz23_start_whatsapp_campaign: {
        Args: { _campaign_id: string }
        Returns: {
          queued_count: number
          should_process: boolean
        }[]
      }
      dz23_validate_coupon: {
        Args: { _code: string; _shop_id: string; _subtotal_cents: number }
        Returns: {
          coupon_id: string
          discount_cents: number
          reason: string
          valid: boolean
        }[]
      }
      dz23_validate_public_booking: {
        Args: {
          _ends_at: string
          _professional_id: string
          _service_id: string
          _shop_id: string
          _starts_at: string
        }
        Returns: {
          authoritative_duration_minutes: number
          authoritative_price: number
          reason: string
        }[]
      }
      dz23_vertical_for_business_type: {
        Args: { p_business_type: string }
        Returns: string
      }
      dz23_whatsapp_conversation_action: {
        Args: { _action: string; _conversation_id: string; _shop_id: string }
        Returns: undefined
      }
      dz23_within_professional_limit: {
        Args: { _shop_id: string }
        Returns: boolean
      }
      eh_agendamento_do_usuario: {
        Args: { _agendado_por: string; _client_id: string }
        Returns: boolean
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
      enqueue_system_whatsapp_reply: {
        Args: {
          p_body: string
          p_conversation_id: string
          p_shop_id: string
          p_source_message_id: string
        }
        Returns: {
          event_id: string
          message_id: string
          outbox_id: string
        }[]
      }
      enqueue_whatsapp_media: {
        Args: {
          _caption?: string
          _file_name: string
          _mime_type: string
          _pedido_id: string
        }
        Returns: {
          event_id: string
          message_id: string
        }[]
      }
      enqueue_whatsapp_reply: {
        Args: {
          _body: string
          _conversation_id: string
          _message_id: string
          _template_id?: string
        }
        Returns: {
          event_id: string
          message_id: string
        }[]
      }
      evolution_compensacao_concluir: {
        Args: {
          _abandonar?: boolean
          _generation: number
          _instance_name: string
          _shop_id: string
          _token: string
        }
        Returns: Json
      }
      evolution_compensacao_iniciar_reconciliacao: {
        Args: { _lease_seconds?: number; _shop_id: string; _token: string }
        Returns: Json
      }
      evolution_compensacoes_pendentes: {
        Args: { _limite?: number }
        Returns: {
          criada_em: string
          instance_name: string
          shop_id: string
          tentativas: number
        }[]
      }
      evolution_nome_instancia: {
        Args: { _base: string; _shop_id: string }
        Returns: string
      }
      evolution_reservar_compensacao: {
        Args: {
          _generation: number
          _instance_name: string
          _lease_seconds?: number
          _shop_id: string
          _token: string
        }
        Returns: Json
      }
      excluir_conta_de_cliente: {
        Args: { _pedido_id: string; _so_conferir?: boolean; _user_id: string }
        Returns: string
      }
      expire_pre_registration_invites: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      expire_shop_claim_invites: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      exportar_dados_do_titular: {
        Args: { _ip?: string; _user_agent?: string; _user_id: string }
        Returns: Json
      }
      fail_sofia_dispatch_outbox: {
        Args: { p_error: string; p_id: string; p_lock_token: string }
        Returns: {
          next_attempt_at: string
          status: string
        }[]
      }
      fail_whatsapp_delivery_outbox: {
        Args: {
          p_error: string
          p_id: string
          p_lock_token: string
          p_terminal?: boolean
        }
        Returns: {
          next_attempt_at: string
          status: string
        }[]
      }
      falhou_limpeza_de_fotos: {
        Args: { _user_id: string }
        Returns: undefined
      }
      finalize_evolution_instance_operation: {
        Args: {
          _generation: number
          _instance_name: string
          _intent: string
          _shop_id: string
          _token: string
        }
        Returns: Json
      }
      fotos_proprias_dos_profissionais: {
        Args: { _shop_id: string }
        Returns: {
          foto_propria: string
          professional_id: string
        }[]
      }
      gate_sofia_dispatch_outbox: {
        Args: {
          p_conversation_id: string
          p_id: string
          p_lock_token: string
          p_shop_id: string
        }
        Returns: {
          allowed: boolean
          reason: string
        }[]
      }
      gate_whatsapp_delivery_outbox: {
        Args: {
          p_conversation_id: string
          p_id: string
          p_lock_token: string
          p_message_id: string
          p_shop_id: string
        }
        Returns: {
          allowed: boolean
          reason: string
          terminal: boolean
        }[]
      }
      get_effective_plan: {
        Args: { _shop_id: string }
        Returns: {
          expires_at: string
          is_override: boolean
          plan: string
          source: string
        }[]
      }
      get_my_shop_id: { Args: Record<PropertyKey, never>; Returns: string }
      get_or_create_evolution_webhook_secret: {
        Args: { _shop_id: string }
        Returns: string
      }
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
          legal_name: string
          pode_editar: boolean
        }[]
      }
      get_vault_secret: { Args: { p_name: string }; Returns: string }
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
      increment_blog_post_views: { Args: { _slug: string }; Returns: undefined }
      increment_blog_view: { Args: { _post_id: string }; Returns: undefined }
      increment_sync_version: {
        Args: { p_professional_id: string }
        Returns: number
      }
      is_shop_manager: {
        Args: { _shop_id: string; _user_id: string }
        Returns: boolean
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
      latest_beauty_schedule_writer: {
        Args: { _shop_id: string }
        Returns: unknown
      }
      latest_beauty_services_writer: {
        Args: { _shop_id: string }
        Returns: unknown
      }
      latest_beauty_team_writer: {
        Args: { _shop_id: string }
        Returns: unknown
      }
      lgpd_abrir_correcao: {
        Args: { _ator_id: string; _pedido_id: string }
        Returns: Json
      }
      lgpd_anonimizar_ficha: {
        Args: { _ator_id: string; _pedido_id: string }
        Returns: Json
      }
      lgpd_apagar_da_newsletter: {
        Args: { _ator_id: string; _email: string; _so_contar: boolean }
        Returns: number
      }
      lgpd_arquivos_a_apagar: { Args: { _limite?: number }; Returns: Json }
      lgpd_arquivos_apagados: { Args: { _ids: number[] }; Returns: number }
      lgpd_atender_correcao: {
        Args: {
          _ator_id: string
          _conferencia?: string
          _pedido_id: string
          _valores: Json
        }
        Returns: string
      }
      lgpd_aviso_entregue: {
        Args: { _canais: string[]; _id: string; _reserva: string }
        Returns: boolean
      }
      lgpd_cancelar_pedido: {
        Args: { _pedido_id: string; _user_id: string }
        Returns: string
      }
      lgpd_definir_prazo_retencao: {
        Args: {
          _aprovar: boolean
          _ator_id: string
          _categoria: string
          _meses: number
        }
        Returns: Json
      }
      lgpd_denuncias_do_contato: {
        Args: { _apagar: boolean; _contato: string }
        Returns: Json
      }
      lgpd_listar_pedidos_da_loja: {
        Args: { _ator_id: string; _shop_id: string }
        Returns: Json
      }
      lgpd_listar_pedidos_plataforma: {
        Args: { _ator_id: string }
        Returns: Json
      }
      lgpd_meus_pedidos: { Args: { _user_id: string }; Returns: Json }
      lgpd_pedir_exclusao_na_loja: {
        Args: { _client_id: string; _sessao: string; _user_id: string }
        Returns: Json
      }
      lgpd_pedir_pelo_telefone: {
        Args: {
          _campos?: string[]
          _fone: string
          _slug: string
          _tipo?: string
        }
        Returns: undefined
      }
      lgpd_plataforma_abrir_pedido: {
        Args: { _ator_id: string; _pedido_id: string }
        Returns: Json
      }
      lgpd_plataforma_atender: {
        Args: {
          _acao: string
          _ator_id: string
          _conferencia?: string
          _justificativa?: string
          _motivo?: string
          _pedido_id: string
        }
        Returns: string
      }
      lgpd_prazo_aprovado: { Args: { _categoria: string }; Returns: number }
      lgpd_prazos_retencao: { Args: { _ator_id: string }; Returns: Json }
      lgpd_recusar_pedido: {
        Args: { _ator_id: string; _motivo: string; _pedido_id: string }
        Returns: string
      }
      lgpd_registrar_conferencia: {
        Args: { _ator_id: string; _conferencia: string; _pedido_id: string }
        Returns: string
      }
      lgpd_registrar_pedido_no_balcao: {
        Args: {
          _ator_id: string
          _campos?: string[]
          _client_id: string
          _conferencia: string
          _tipo?: string
        }
        Returns: Json
      }
      lgpd_reservar_aviso_de_prazo: {
        Args: Record<PropertyKey, never>
        Returns: {
          email: string
          fuso: string
          id: string
          loja: string
          loja_id: string
          marco: number
          prazo_em: string
          reserva: string
          user_id: string
        }[]
      }
      liberar_foto_de_perfil: {
        Args: { _reserva: string; _user_id: string }
        Returns: undefined
      }
      ligar_conta_ao_profissional: {
        Args: {
          _ator: string
          _professional_id: string
          _shop_id: string
          _user_id: string
        }
        Returns: Json
      }
      limpezas_de_fotos_pendentes: {
        Args: { _limite?: number; _somente?: string }
        Returns: {
          caminhos: string[]
          pasta_publica: string
          registrada_em: string
          tentativas: number
          user_id: string
        }[]
      }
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
      list_public_booking_prices: {
        Args: { _shop_id: string }
        Returns: {
          duration_minutes: number
          preco_tipo: string
          price: number
          professional_id: string
          service_id: string
        }[]
      }
      list_public_booking_professionals: {
        Args: { _service_id: string; _shop_id: string }
        Returns: {
          id: string
          name: string
          photo_url: string
          specialty: string
        }[]
      }
      list_public_booking_team: {
        Args: { _shop_id: string }
        Returns: {
          id: string
          name: string
          photo_url: string
          service_ids: string[]
          specialty: string
        }[]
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
          preco_tipo: string
          price: number
          public_visible: boolean
          return_after_days: number | null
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
      list_services_inventory_admin: {
        Args: { _shop_id: string }
        Returns: {
          active: boolean
          buffer_minutes: number
          category: string
          commission_pct: number
          created_at: string
          duration_minutes: number
          id: string
          name: string
          price: number
          public_visible: boolean
          shop_id: string
          updated_at: string
        }[]
      }
      lock_appointment_actor_scope: {
        Args: { _actor_id: string; _professional_id: string; _shop_id: string }
        Returns: string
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
      marcar_foto_de_perfil: {
        Args: {
          _caminho: string
          _em: string
          _reserva: string
          _tipo: string
          _user_id: string
        }
        Returns: boolean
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
        Args: Record<PropertyKey, never>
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
      persist_whatsapp_message_with_sofia_outbox: {
        Args: {
          p_body: string
          p_conversation_id: string
          p_direction: string
          p_external_id: string
          p_media_type: string
          p_media_url: string
          p_shop_id: string
          p_sofia_idempotency_key?: string
          p_sofia_payload?: Json
          p_status: string
        }
        Returns: {
          message_id: string
          message_inserted: boolean
          outbox_enqueued: boolean
          outbox_id: string
        }[]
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
      pre_registration_metrics: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      projecao_expediente: { Args: { _shop_id: string }; Returns: Json }
      prorrogar_foto_de_perfil: {
        Args: { _reserva: string; _user_id: string }
        Returns: boolean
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
      redeem_pre_registration_claim: {
        Args: { _ramos?: string[]; _token_hash: string; _user_id: string }
        Returns: {
          error: string
          ok: boolean
          shop_id: string
        }[]
      }
      redeem_reward_safe: {
        Args: {
          p_appointment_id?: string
          p_client_id: string
          p_created_by?: string
          p_idempotency_key?: string
          p_notes?: string
          p_reward_id: string
          p_shop_id: string
        }
        Returns: {
          o_applied_value_cents: number
          o_cost_cashback_cents: number
          o_cost_points: number
          o_discount_pct: number
          o_kind: string
          o_redemption_id: string
          o_service_id: string
        }[]
      }
      redeem_shop_claim_invite: {
        Args: { _ramos?: string[]; _token_hash: string; _user_id: string }
        Returns: {
          error: string
          ok: boolean
          shop_id: string
        }[]
      }
      registrar_limpeza_de_fotos: {
        Args: { _user_id: string }
        Returns: undefined
      }
      registrar_token_aparelho: {
        Args: {
          p_platform: string
          p_tenant: string
          p_token: string
          p_user: string
        }
        Returns: boolean
      }
      release_conversation: {
        Args: { _conversation_id: string }
        Returns: undefined
      }
      release_evolution_instance_operation: {
        Args: { _generation: number; _shop_id: string; _token: string }
        Returns: Json
      }
      replace_service_consumption_templates: {
        Args: { _items: Json; _service_id: string; _shop_id: string }
        Returns: number
      }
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
      reschedule_appointment_authorized: {
        Args: { _appointment_id: string; _starts_at: string }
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
      reservar_foto_de_perfil: { Args: { _user_id: string }; Returns: string }
      reserve_pre_registration_slug: {
        Args: { _pre_registration_id: string }
        Returns: boolean
      }
      resolve_public_booking_window: {
        Args: {
          _local_date: string
          _local_time: string
          _service_id: string
          _shop_id: string
        }
        Returns: {
          ends_at: string
          starts_at: string
        }[]
      }
      revogar_acesso_do_profissional: {
        Args: {
          _ator: string
          _conta_esperada: string
          _professional_id: string
          _shop_id: string
        }
        Returns: Json
      }
      salvar_expediente_cas: {
        Args: { _dias: Json; _shop_id: string }
        Returns: undefined
      }
      saude_da_troca_de_telefone: {
        Args: Record<PropertyKey, never>
        Returns: {
          com_muitas_tentativas: number
          mais_antiga_horas: number
          pendentes: number
          ultimo_erro: string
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
      save_professional_with_services: {
        Args: {
          _active: boolean
          _commission_pct: number
          _name: string
          _photo_url: string
          _professional_id: string
          _service_ids: string[]
          _shop_id: string
          _specialty: string
          _user_id: string
        }
        Returns: {
          professional_id: string
          services_count: number
        }[]
      }
      search_barber_catalog: {
        Args: {
          _availability?: boolean
          _city?: string
          _cursor?: string
          _data?: string
          _neighborhood?: string
          _page?: number
          _page_size?: number
          _query?: string
          _service?: string
          _state?: string
        }
        Returns: Json
      }
      search_barber_catalog_nearby: {
        Args: {
          _availability?: boolean
          _city?: string
          _cursor?: string
          _data?: string
          _latitude?: number
          _longitude?: number
          _neighborhood?: string
          _page?: number
          _page_size?: number
          _query?: string
          _radius_km?: number
          _service?: string
          _state?: string
        }
        Returns: Json
      }
      seed_default_business_hours: {
        Args: { _shop_id: string }
        Returns: undefined
      }
      set_appointment_status_authorized: {
        Args: { _actor_id: string; _appointment_id: string; _status: string }
        Returns: {
          appointment_id: string
          consumptions_created: number
          idempotent_hit: boolean
          stock_movements_created: number
        }[]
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
      sofia_reservar_por_mensagem: {
        Args: {
          _client_id: string
          _ends_at: string
          _execucao: string
          _message_id: string
          _notes?: string
          _pessoa?: string
          _price: number
          _professional_id: string
          _service_id: string
          _shop_id: string
          _so_consultar?: boolean
          _starts_at: string
        }
        Returns: {
          atendidos: Json
          erro: string
          ok: boolean
          pacote_consumido: boolean
          pacote_erro: string
          profissional_id: string
          reserva_id: string
          sessoes_restantes: number
          situacao: string
          status_reserva: string
        }[]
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
      switch_whatsapp_provider: {
        Args: { _provider: string; _shop_id: string }
        Returns: undefined
      }
      upsert_service_consumption_template: {
        Args: {
          _active?: boolean
          _expected_quantity: number
          _product_id: string
          _service_id: string
          _shop_id: string
        }
        Returns: {
          expected_quantity: number
          template_id: string
        }[]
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
        | "PAYMENT_CONFIRMED"
        | "PAYMENT_FAILED"
        | "WHATSAPP_REPLY_REQUESTED"
        | "WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED"
        | "CLIENT_UPSERTED"
        | "APPOINTMENT_SERIES_CREATED"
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
        "PAYMENT_CONFIRMED",
        "PAYMENT_FAILED",
        "WHATSAPP_REPLY_REQUESTED",
        "WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED",
        "CLIENT_UPSERTED",
        "APPOINTMENT_SERIES_CREATED",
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
