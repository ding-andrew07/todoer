/** Colors and icons a project can have. The names are the ones Todoist exports, so imports keep their look. */
import {
  Baby, Bed, Bike, Book, Bookmark, Bot, Brain, Briefcase, Bug, Building2, Cake, Calendar, Camera, Car, Code, Coffee,
  CreditCard, DollarSign, Dumbbell, Film, Flag, FlaskConical, Folder, Gamepad2, Gift, Globe, GraduationCap, Hammer,
  Hash, Heart, HeartPulse, House, Inbox, Key, Landmark, Laptop, Lightbulb, ListChecks, Mail, MapPin, MessageCircle,
  Moon, Mountain, Music, Package, Palette, PawPrint, Pencil, Phone, PiggyBank, Pill, Plane, Puzzle, Receipt, Recycle,
  Rocket, Scale, Shield, Shirt, ShoppingCart, Sprout, SquareTerminal, Star, Sun, Target, Tent, TreePine, TrendingUp,
  Trophy, User, Users, Utensils, Wallet, Wrench,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Project } from '@todoer/core';

export const PROJECT_COLORS = [
  { name: 'berry_red', label: 'Berry red' },
  { name: 'red', label: 'Red' },
  { name: 'orange', label: 'Orange' },
  { name: 'yellow', label: 'Yellow' },
  { name: 'olive_green', label: 'Olive green' },
  { name: 'lime_green', label: 'Lime green' },
  { name: 'green', label: 'Green' },
  { name: 'mint_green', label: 'Mint green' },
  { name: 'teal', label: 'Teal' },
  { name: 'sky_blue', label: 'Sky blue' },
  { name: 'light_blue', label: 'Light blue' },
  { name: 'blue', label: 'Blue' },
  { name: 'grape', label: 'Grape' },
  { name: 'violet', label: 'Violet' },
  { name: 'lavender', label: 'Lavender' },
  { name: 'magenta', label: 'Magenta' },
  { name: 'salmon', label: 'Salmon' },
  { name: 'charcoal', label: 'Charcoal' },
  { name: 'grey', label: 'Grey' },
  { name: 'taupe', label: 'Taupe' },
] as const;

const known = new Set<string>(PROJECT_COLORS.map((c) => c.name));

/** A CSS color that suits the current theme. Unknown names become charcoal. */
export function projectColor(name: string): string {
  return `var(--project-${known.has(name) ? name : 'charcoal'})`;
}

/** The empty name is the default. */
export const PROJECT_ICONS: readonly { name: string; label: string; icon: LucideIcon }[] = [
  { name: '', label: 'Hash', icon: Hash },
  { name: 'briefcase', label: 'Briefcase', icon: Briefcase },
  { name: 'house', label: 'House', icon: House },
  { name: 'school_cap', label: 'School cap', icon: GraduationCap },
  { name: 'lightbulb', label: 'Light bulb', icon: Lightbulb },
  { name: 'dollarsign', label: 'Dollar', icon: DollarSign },
  { name: 'chart_line_uptrend_xyaxis_in_square', label: 'Rising chart', icon: TrendingUp },
  { name: 'command_prompt', label: 'Command prompt', icon: SquareTerminal },
  { name: 'checkmark_line_3', label: 'Checklist', icon: ListChecks },
  { name: 'laptop', label: 'Laptop', icon: Laptop },
  { name: 'book', label: 'Book', icon: Book },
  // Our own from here on. Names are stored with projects, so they must not change.
  { name: 'folder', label: 'Folder', icon: Folder },
  { name: 'calendar', label: 'Calendar', icon: Calendar },
  { name: 'target', label: 'Target', icon: Target },
  { name: 'flag', label: 'Flag', icon: Flag },
  { name: 'star', label: 'Star', icon: Star },
  { name: 'heart', label: 'Heart', icon: Heart },
  { name: 'bookmark', label: 'Bookmark', icon: Bookmark },
  { name: 'users', label: 'People', icon: Users },
  { name: 'user', label: 'Person', icon: User },
  { name: 'baby', label: 'Baby', icon: Baby },
  { name: 'message', label: 'Messages', icon: MessageCircle },
  { name: 'mail', label: 'Mail', icon: Mail },
  { name: 'phone', label: 'Phone', icon: Phone },
  { name: 'building', label: 'Building', icon: Building2 },
  { name: 'landmark', label: 'Bank', icon: Landmark },
  { name: 'wallet', label: 'Wallet', icon: Wallet },
  { name: 'credit_card', label: 'Credit card', icon: CreditCard },
  { name: 'receipt', label: 'Receipt', icon: Receipt },
  { name: 'piggy_bank', label: 'Savings', icon: PiggyBank },
  { name: 'scale', label: 'Legal', icon: Scale },
  { name: 'shopping_cart', label: 'Shopping', icon: ShoppingCart },
  { name: 'gift', label: 'Gift', icon: Gift },
  { name: 'package', label: 'Package', icon: Package },
  { name: 'shirt', label: 'Clothes', icon: Shirt },
  { name: 'key', label: 'Key', icon: Key },
  { name: 'bed', label: 'Bed', icon: Bed },
  { name: 'wrench', label: 'Repairs', icon: Wrench },
  { name: 'hammer', label: 'Hammer', icon: Hammer },
  { name: 'recycle', label: 'Recycling', icon: Recycle },
  { name: 'utensils', label: 'Food', icon: Utensils },
  { name: 'coffee', label: 'Coffee', icon: Coffee },
  { name: 'cake', label: 'Cake', icon: Cake },
  { name: 'dumbbell', label: 'Workout', icon: Dumbbell },
  { name: 'bike', label: 'Bike', icon: Bike },
  { name: 'trophy', label: 'Trophy', icon: Trophy },
  { name: 'heart_pulse', label: 'Health', icon: HeartPulse },
  { name: 'pill', label: 'Medicine', icon: Pill },
  { name: 'brain', label: 'Brain', icon: Brain },
  { name: 'car', label: 'Car', icon: Car },
  { name: 'plane', label: 'Plane', icon: Plane },
  { name: 'map_pin', label: 'Place', icon: MapPin },
  { name: 'globe', label: 'Globe', icon: Globe },
  { name: 'tent', label: 'Camping', icon: Tent },
  { name: 'mountain', label: 'Mountain', icon: Mountain },
  { name: 'sprout', label: 'Plant', icon: Sprout },
  { name: 'tree', label: 'Tree', icon: TreePine },
  { name: 'paw', label: 'Pet', icon: PawPrint },
  { name: 'sun', label: 'Sun', icon: Sun },
  { name: 'moon', label: 'Moon', icon: Moon },
  { name: 'music', label: 'Music', icon: Music },
  { name: 'film', label: 'Film', icon: Film },
  { name: 'gamepad', label: 'Games', icon: Gamepad2 },
  { name: 'camera', label: 'Camera', icon: Camera },
  { name: 'palette', label: 'Art', icon: Palette },
  { name: 'pencil', label: 'Writing', icon: Pencil },
  { name: 'code', label: 'Code', icon: Code },
  { name: 'bug', label: 'Bug', icon: Bug },
  { name: 'bot', label: 'Robot', icon: Bot },
  { name: 'flask', label: 'Science', icon: FlaskConical },
  { name: 'rocket', label: 'Rocket', icon: Rocket },
  { name: 'shield', label: 'Shield', icon: Shield },
  { name: 'puzzle', label: 'Puzzle', icon: Puzzle },
];

const icons = new Map(PROJECT_ICONS.map((i) => [i.name, i.icon]));

export function ProjectIcon({ project, size = 18 }: {
  project: Pick<Project, 'icon' | 'color' | 'isInbox'>; size?: number;
}): ReactNode {
  const Icon = project.isInbox ? Inbox : icons.get(project.icon) ?? Hash;
  return <Icon size={size} color={project.isInbox ? 'currentColor' : projectColor(project.color)} aria-hidden="true" />;
}
