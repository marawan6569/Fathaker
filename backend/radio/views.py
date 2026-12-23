from django.contrib import messages
from django.shortcuts import redirect
from django.urls import reverse
from django.templatetags.static import static
from django.views.generic import TemplateView
from django.shortcuts import get_object_or_404
from django.db import transaction
from rest_framework.views import APIView
from rest_framework.permissions import IsAdminUser, AllowAny
from rest_framework.response import Response
from rest_framework import status, serializers
from drf_spectacular.utils import extend_schema, OpenApiParameter, inline_serializer
from core.models import NavLink
from .models import Radio


class RadioRankMove(APIView):
    """Swap a station with its neighbour. Writes nothing but the two ranks."""
    allowed_methods = ['get']
    permission_classes = [IsAdminUser]
    step = 0

    def get(self, request, *args, **kwargs):
        try:
            name, old, new = self.swap(self.kwargs.get('id'))
            messages.success(request, f'{name} rank changed from {old} to {new} successfully.')
        except Exception as e:
            messages.error(request, f'Failed to swap ranks.\n Errors: {e}')

        referer = request.META.get('HTTP_REFERER')
        return redirect(referer if referer else reverse("admin:radio_radio_changelist"))

    @transaction.atomic
    def swap(self, radio_id):
        neighbour_id = Radio.objects.values_list('pk', flat=True).get(rank=Radio.objects.get(pk=radio_id).rank + self.step)
        # Locked in one order, then read again: another swap may have finished in between.
        locked = {r.pk: r for r in Radio.objects.select_for_update().filter(pk__in=[radio_id, neighbour_id]).order_by('pk')}
        radio, neighbour = locked[radio_id], locked[neighbour_id]
        if neighbour.rank != radio.rank + self.step:
            raise RuntimeError('The ranks were changed at the same time. Try again.')
        Radio.objects.filter(pk=radio_id).update(rank=-radio_id)  # free the unique value
        Radio.objects.filter(pk=neighbour_id).update(rank=radio.rank)
        Radio.objects.filter(pk=radio_id).update(rank=neighbour.rank)
        return radio.name, radio.rank, neighbour.rank


class RadioRankDown(RadioRankMove):
    step = 1

    @extend_schema(
        summary='Move radio rank down',
        description='Swap the radio with the one below it. Admin only. Redirects back to the referring page.',
        parameters=[
            OpenApiParameter(name='id', type=int, location=OpenApiParameter.PATH, description='Radio ID'),
        ],
        responses={302: None},
    )
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)


class RadioRankUp(RadioRankMove):
    step = -1

    @extend_schema(
        summary='Move radio rank up',
        description='Swap the radio with the one above it. Admin only. Redirects back to the referring page.',
        parameters=[
            OpenApiParameter(name='id', type=int, location=OpenApiParameter.PATH, description='Radio ID'),
        ],
        responses={302: None},
    )
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)


class RadiosList(TemplateView):
    template_name = "radio/radios_list.html"

    def get_context_data(self, **kwargs):
        data = super().get_context_data()
        data['radios'] = Radio.objects.filter(is_active=True).prefetch_related("tags")
        data['current_page_link'] = get_object_or_404(NavLink, name="radios_list")
        return data


class RadioDetail(TemplateView):
    template_name = "radio/radio_detail.html"

    def get_context_data(self, **kwargs):
        data = super().get_context_data(**kwargs)
        radio = get_object_or_404(Radio, slug=self.kwargs['slug'], is_active=True)
        Radio.count(pk=radio.pk, views=1)
        radio.refresh_from_db()
        data['radio'] = radio
        data['radio_image_url'] = self.request.build_absolute_uri(
            radio.image.url if radio.image else static('radio/img/radio_img_not_available.png')
        )
        data['current_page_link'] = get_object_or_404(NavLink, name="radios_list")
        return data


class RadioLike(APIView):
    permission_classes = [AllowAny]

    @extend_schema(
        summary='Like a radio station',
        description='Increment the like count for a radio station. Returns the updated like count.',
        parameters=[
            OpenApiParameter(name='slug', type=str, location=OpenApiParameter.PATH, description='Radio slug'),
        ],
        request=None,
        responses=inline_serializer(
            name='RadioLikeResponse',
            fields={'likes_count': serializers.IntegerField()},
        ),
    )
    def post(self, request, slug):
        radio = get_object_or_404(Radio, slug=slug, is_active=True)
        Radio.count(pk=radio.pk, likes=1)
        radio.refresh_from_db()
        return Response({'likes_count': radio.likes_count}, status=status.HTTP_200_OK)
